// Independent acceptance matrix for PHASE3_WIKI_CONTRACT.md sections A and D:
// optional version-bound selection metadata plus the deterministic
// optimization-hypothesis selector and its retrieval path.
//
// The selector itself is pure. Everything else runs against the real experience
// repository (atomic file store), the real experience contract retrieval and the
// real HTTP application API used as the only writer of selection metadata. No
// Runtime, provider, model, network, Python or GPU process is started.
//
// This file was written before the parallel A/B candidates were combined; until
// the combination provides `client-runtime/experience-selection.mjs` and the
// selection-aware retrieval/import path it can only be syntax-checked, and the
// author phase runs `node --check` only. A green run after combination is
// contract/integration evidence for the frozen interface: it is software
// correctness, not a claim about selection benefit, model quality, GPU behaviour
// or the historical strict N20.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createExperienceRepository } from '../client-runtime/experience-repository.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { createExperienceApiService } from '../client-runtime/application/experience-api-service.mjs';
import {
  validateExperienceStore, formatExperienceContext,
  EXPERIENCE_SELECTION_POLICY_VERSION, EXPERIENCE_SELECTION_SCHEMA_VERSION, EXPERIENCE_LIMITS,
} from '../client-runtime/experience-contract.mjs';
import { buildKernelWikiSnapshot, applyKernelWikiSnapshot } from '../client-runtime/kernel-wiki-import.mjs';
import { WIKI_SELECTION_POLICY_VERSION, normalizeSelectionMetadata, rankExperienceCandidates } from '../client-runtime/experience-selection.mjs';
import { evaluateDiagnosticEvidence, DIAGNOSTIC_REASONS } from '../client-runtime/evidence-decision.mjs';

const SOURCE_COMMIT = 'b6b4301f15e8ce6955a56776690643ce5db369e6';
const PROJECT = 'project-a';
const SOFT_RENDER_BYTES = 24 * 1024;
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'operator-selection-test-'));
const CLOCK_BASE = '2026-09-15T00:00:00.000Z';
let clock = CLOCK_BASE;
const now = () => clock;
const advance = (seconds = 60) => { clock = new Date(Date.parse(clock) + seconds * 1000).toISOString(); };
let passed = 0;
let failed = 0;
// Every independent case is isolated: the clock restarts, a failure is reported
// with its own name and stack, and the remaining cases still run so one
// combination collects every error instead of only the first. Any failed case
// makes the file exit non-zero, so a partial run is never reported as green.
const test = async (name, run) => {
  clock = CLOCK_BASE;
  try {
    await run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}\n${error?.stack ?? error}`);
  }
};
// A rejected operation must fail for its own rule with an explicit domain error
// code, never with an unrelated TypeError or an assertion raised by a broken
// fixture. The selection module's own code names are not frozen by the contract,
// so this pins the code kind; the frozen domain codes are asserted exactly where
// the existing experience contract already fixes them.
const codedFailure = (error) => {
  assert.ok(error instanceof Error, `a rejected operation must throw an Error, saw ${String(error)}`);
  assert.match(String(error?.code ?? ''), /^[A-Z][A-Z0-9_]+$/u, `a rejected operation must carry an explicit domain error code, saw ${JSON.stringify(error?.code)}`);
  return true;
};

const target = (overrides = {}) => ({ hardware: ['nvidia-gpu'], architecture: ['sm86'], capabilities: [], software: [], ...overrides });
const features = (...list) => list;
const selection = (overrides = {}) => ({ policyVersion: WIKI_SELECTION_POLICY_VERSION, features: [], target: target(), ...overrides });
const query = (overrides = {}) => ({
  projectId: PROJECT, missionId: 'mission-1', roundId: 'mission-1:round:1',
  scope: { hardware: ['nvidia-gpu'], architecture: ['sm86'] },
  ...overrides,
});
// A bounded, valid feature that matches nothing: it keeps the request on the
// documented path without pulling any Wiki unit into the result.
const noMatch = () => ({ kind: 'technique', value: 'tech-none', basis: 'Unverified direction; no Wiki unit is expected to match.' });
const headList = (records) => [...new Map(records.map((record) => [record.id, record])).values()];
const idsOf = (entries) => entries.map((entry) => entry.id);
const indexOfId = (entries, id) => idsOf(entries).indexOf(id);
const titleOf = (records, title) => {
  const record = records.find((item) => item.title === title);
  assert.ok(record, `expected a stored record titled ${title}`);
  return record;
};
const ranks = (records, options) => rankExperienceCandidates(records, { target: target(), ...options });
// The audit's container for per-selected-unit snapshot identity is not frozen
// (it may be a source list, a map keyed by record id, or fields on the selected
// entries themselves), but the audited facts are: every selected unit names its
// own record identity and its own source commit/digest, so two selected units
// can never collapse into one audited source identity.
const sourceEntryId = (entry) => entry?.recordId ?? entry?.id ?? entry?.experienceId ?? null;
const sourceEntryDigest = (entry) => entry?.unitDigest ?? entry?.digest ?? null;
const sourceEntries = (audit) => {
  const found = [];
  const visit = (value, depth) => {
    if (!value || typeof value !== 'object' || depth > 3) return;
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    if (sourceEntryId(value) !== null) found.push(value);
    for (const entry of Object.values(value)) visit(entry, depth + 1);
  };
  visit(audit, 0);
  return found;
};
// The selected source identity of one record: the audited entry that names this
// record and carries a source digest.
const auditedSourceOf = (audit, record) => sourceEntries(audit)
  .find((entry) => sourceEntryId(entry) === record.id && typeof sourceEntryDigest(entry) === 'string');

// --- KernelWiki source pages; the production importer is the only writer of selection metadata ---
const list = (values) => `[${values.map((value) => `"${value}"`).join(', ')}]`;
const block = (key, values) => (values.length ? [`${key}:`, ...values.map((value) => `  - ${value}`)] : [`${key}: []`]);
const page = ({ id, title, type = 'technique', tags = [], symptoms = [], techniques = [], architectures = [], body = 'Reviewed guidance body.' }) => ({
  path: `wiki/techniques/${id}.md`,
  text: [
    '---',
    `id: ${id}`,
    `title: "${title}"`,
    `type: ${type}`,
    `tags: ${list(tags)}`,
    ...block('symptoms', symptoms),
    ...block('candidate_techniques', techniques),
    ...block('architectures', architectures),
    'performance_claims:',
    '  speedup: "1.4x"',
    '  nested:',
    '    verified: true',
    '    note: "upstream claim, never selection input"',
    '---',
    '',
    body,
    '',
  ].join('\n'),
});
const review = (pageId, reviewId, architectures, overrides = {}) => ({
  pageId, reviewId, mode: 'architecture-specific',
  hardware: ['nvidia-gpu'], architectures, requiredCapabilities: [], software: [], ...overrides,
});
const archReview = (pageId) => review(pageId, `review-sm86-${pageId}`, ['sm86']);
const transferReview = (pageId, content) => review(pageId, `review-transfer-${pageId}`, ['sm86'], {
  mode: 'reviewed-transfer', content,
});
const setup = async (name, { pages = [], reviews = [], projectId = PROJECT } = {}) => {
  const rootDir = path.join(scratch, name);
  const repository = createExperienceRepository({ rootDir });
  let snapshot = null;
  if (pages.length > 0) {
    snapshot = buildKernelWikiSnapshot({ pages, sourceCommit: SOURCE_COMMIT, reviews });
    await repository.transact((draft) => applyKernelWikiSnapshot(draft, snapshot, { projectId, now: now(), author: 'phase3-import' }));
  }
  const service = createExperienceService({ repository, now, createId: () => `EXP-${randomUUID()}` });
  return { rootDir, repository, service, snapshot, file: path.join(rootDir, 'experiences.json'), store: await repository.read() };
};
const currentRecords = async (service) => (await service.read(null, { projectId: PROJECT })).experiences;
const createLocal = (service, title, overrides = {}) => service.create({
  projectId: PROJECT, visibility: 'project', title,
  content: `Local observation: ${title}.`, author: 'tester',
  scope: { hardware: ['nvidia-gpu'], architecture: ['sm86'] }, ...overrides,
});

const baseMetadata = () => ({
  source: 'kernel-wiki',
  sourceCommit: SOURCE_COMMIT,
  sourcePath: 'wiki/techniques/tail-handling.md',
  pageId: 'tail-handling',
  sourceDigest: 'a'.repeat(64),
  unitDigest: 'b'.repeat(64),
  type: 'technique',
  topics: ['vectorization'],
  symptoms: ['tail-effect'],
  candidateTechniques: ['masked-tail-loop'],
  architectures: ['sm86'],
  applicability: {
    mode: 'architecture-specific', reviewId: 'review-sm86-tail-handling',
    hardware: ['nvidia-gpu'], architectures: ['sm86'], requiredCapabilities: [], software: [],
  },
});
const metadataApplicability = (overrides) => ({ ...baseMetadata(), applicability: { ...baseMetadata().applicability, ...overrides } });
const diagnosticDigest = (character) => character.repeat(64);
// The complete, schema-valid tracer envelope: every negative case below mutates
// exactly one aspect of it, so it fails on its intended branch.
const tracerEnvelope = (overrides = {}) => ({
  format: 'operator-trace/v1', status: 'completed', source: 'mctracer', simulated: false,
  binding: { candidateDigest: diagnosticDigest('c'), runId: 'run-1' },
  artifacts: ['artifacts/mctracer/stdout.json'],
  events: [{ category: 'kernel', name: 'vector_add_kernel', startUs: 0, durationUs: 12.5 }],
  ...overrides,
});
const tracerBinding = { candidateDigest: diagnosticDigest('c'), runId: 'run-1' };

try {
  await test('the D selection policy version is the frozen value', async () => {
    assert.equal(WIKI_SELECTION_POLICY_VERSION, 'operator-studio.optimization-hypothesis-selection/v1');
    assert.notEqual(WIKI_SELECTION_POLICY_VERSION, EXPERIENCE_SELECTION_POLICY_VERSION);
  });

  await test('selection metadata is canonical, bounded, and rejects malformed or unsafe values', async () => {
    const normalized = normalizeSelectionMetadata(baseMetadata());
    const metadataKeys = ['applicability', 'architectures', 'candidateTechniques', 'pageId', 'source', 'sourceCommit', 'sourceDigest', 'sourcePath', 'symptoms', 'topics', 'type', 'unitDigest'];
    const applicabilityKeys = ['architectures', 'hardware', 'mode', 'requiredCapabilities', 'reviewId', 'software'];
    assert.deepEqual(Object.keys(normalized).filter((key) => !metadataKeys.includes(key)), [], 'metadata carries no key outside the frozen set');
    for (const key of ['source', 'sourceCommit', 'sourcePath', 'pageId', 'sourceDigest', 'unitDigest', 'type', 'applicability']) assert.ok(Object.hasOwn(normalized, key), `metadata keeps ${key}`);
    for (const key of ['topics', 'symptoms', 'candidateTechniques', 'architectures']) assert.ok(normalized[key] === undefined || Array.isArray(normalized[key]), `${key} stays a bounded array`);
    assert.deepEqual(Object.keys(normalized.applicability).filter((key) => !applicabilityKeys.includes(key)), []);
    for (const key of ['mode', 'reviewId', 'hardware', 'architectures']) assert.ok(Object.hasOwn(normalized.applicability, key), `applicability keeps ${key}`);
    assert.equal(normalized.source, 'kernel-wiki');
    assert.equal(normalized.sourceCommit, SOURCE_COMMIT);
    assert.equal(normalized.pageId, 'tail-handling');
    assert.equal(normalized.applicability.mode, 'architecture-specific');
    assert.equal(normalized.applicability.reviewId, 'review-sm86-tail-handling');
    // Duplicate array entries must never survive normalization (accepted either by
    // de-duplication or by an explicit rejection).
    const deduped = (() => {
      try { return normalizeSelectionMetadata({ ...baseMetadata(), topics: ['vectorization', 'vectorization', 'tiling'] }).topics; }
      catch { return ['vectorization', 'tiling']; }
    })();
    assert.equal(new Set(deduped).size, deduped.length);
    const unreviewed = normalizeSelectionMetadata(metadataApplicability({ mode: 'unreviewed', reviewId: null, architectures: [] }));
    assert.equal(unreviewed.applicability.mode, 'unreviewed');
    assert.equal(unreviewed.applicability.reviewId, null);

    // Each negative is the complete valid metadata with one aspect broken.
    const invalid = {
      'unknown key': { ...baseMetadata(), confidence: 0.87 },
      'unknown source': { ...baseMetadata(), source: 'vendor-blog' },
      'uppercase commit': { ...baseMetadata(), sourceCommit: SOURCE_COMMIT.toUpperCase() },
      'short commit': { ...baseMetadata(), sourceCommit: 'b6b4301f' },
      'path escape': { ...baseMetadata(), sourcePath: 'wiki/../secret.md' },
      'path outside wiki': { ...baseMetadata(), sourcePath: 'docs/page.md' },
      'absolute path': { ...baseMetadata(), sourcePath: '/etc/wiki/page.md' },
      'unsafe page id': { ...baseMetadata(), pageId: 'bad id!' },
      'bad source digest': { ...baseMetadata(), sourceDigest: 'z'.repeat(64) },
      'short unit digest': { ...baseMetadata(), unitDigest: 'b'.repeat(63) },
      'too many topics': { ...baseMetadata(), topics: Array.from({ length: 33 }, (_, index) => `topic-${index}`) },
      'oversized topic': { ...baseMetadata(), topics: ['x'.repeat(161)] },
      'empty type': { ...baseMetadata(), type: '   ' },
      'unknown mode': metadataApplicability({ mode: 'verified' }),
      'transfer without review': metadataApplicability({ mode: 'reviewed-transfer', reviewId: null }),
      'unreviewed with review': metadataApplicability({ mode: 'unreviewed', reviewId: 'review-1' }),
      'architecture-specific without architecture': metadataApplicability({ mode: 'architecture-specific', architectures: [] }),
      'reviewed transfer without target architecture': metadataApplicability({ mode: 'reviewed-transfer', reviewId: 'review-1', architectures: [] }),
      'missing applicability': { ...baseMetadata(), applicability: undefined },
      'array instead of object': [baseMetadata()],
      'null': null,
    };
    for (const [label, value] of Object.entries(invalid)) assert.throws(() => normalizeSelectionMetadata(value), codedFailure, `${label} must fail explicitly`);
    // Unreviewed metadata is legal but its reviewId must be null; sm80 is never
    // inferred to satisfy sm86, so a foreign architecture stays a foreign value.
    const sm100 = normalizeSelectionMetadata(metadataApplicability({ mode: 'architecture-specific', reviewId: 'review-sm100', architectures: ['sm100'] }));
    assert.deepEqual(sm100.applicability.architectures, ['sm100']);
  });

  await test('generic create/update reject selectionMetadata and schema-1 records stay byte-compatible', async () => {
    const { service, repository, file } = await setup('metadata-entry');
    const api = createExperienceApiService({ loadState: async () => ({ projects: [{ id: PROJECT }, { id: 'project-b' }] }), experiences: service });
    const created = await createLocal(service, 'Plain guidance');
    assert.equal(Object.hasOwn(created.experience, 'selectionMetadata'), false, 'absent metadata is omitted, never null-filled');
    const bytesBefore = await fs.readFile(file, 'utf8');
    await assert.rejects(api.create(PROJECT, {
      title: 'Smuggled metadata', content: 'Not through the import API.', author: 'tester',
      selectionMetadata: baseMetadata(),
    }), (error) => error.code === 'EXPERIENCE_INVALID', 'the generic HTTP create path must reject selectionMetadata');
    await assert.rejects(api.update(PROJECT, created.experience.id, {
      selectionMetadata: baseMetadata(), expectedVersion: created.experience.version,
    }), (error) => error.code === 'EXPERIENCE_INVALID', 'the generic HTTP update path must reject selectionMetadata');
    // The rejection belongs to the domain write path, not to an HTTP-layer field
    // filter: the generic service port refuses the same property directly.
    await assert.rejects(service.create({
      projectId: PROJECT, visibility: 'project', title: 'Smuggled service metadata',
      content: 'Not through the import API.', author: 'tester', selectionMetadata: baseMetadata(),
    }), (error) => error.code === 'EXPERIENCE_INVALID', 'the generic service create path must reject selectionMetadata');
    await assert.rejects(service.update(created.experience.id, { selectionMetadata: baseMetadata() }, {
      projectId: PROJECT, expectedVersion: created.experience.version,
    }), (error) => error.code === 'EXPERIENCE_INVALID', 'the generic service update path must reject selectionMetadata');
    assert.equal(await fs.readFile(file, 'utf8'), bytesBefore, 'a rejected generic write changes nothing');
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(raw.schemaVersion, 1);
    assert.equal(JSON.stringify(raw).includes('selectionMetadata'), false);
    validateExperienceStore(raw);
    // The explicit import path is the entry: after combination it is the only
    // writer that stores metadata, and it keeps the schema-1 store shape.
    const wikiPage = page({ id: 'tail-handling', title: 'Imported page', tags: ['vectorization'], symptoms: ['tail-effect'], techniques: ['masked-tail-loop'], architectures: ['sm86'] });
    const snapshot = buildKernelWikiSnapshot({ pages: [wikiPage], sourceCommit: SOURCE_COMMIT, reviews: [archReview('tail-handling')] });
    await service.importKernelWiki(snapshot, { projectId: PROJECT, author: 'phase3-import' });
    const imported = (await currentRecords(service)).find((record) => record.title === 'Imported page');
    assert.ok(imported, 'the import API stores the page');
    assert.equal(imported.selectionMetadata.source, 'kernel-wiki', 'the import API is the metadata entry');
    assert.equal((await repository.read()).schemaVersion, 1, 'the store schema stays 1 after an import');
    const migrated = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(migrated.schemaVersion, 1);
    assert.equal(migrated.records.find((record) => record.id === created.experience.id).selectionMetadata, undefined, 'historical records keep their exact shape');
    validateExperienceStore(migrated);
  });

  await test('a query without selection keeps legacy ordering, policy version and frozen-context validity', async () => {
    const { service, repository } = await setup('legacy-ordering');
    const first = await createLocal(service, 'Oldest guidance');
    advance(); const second = await createLocal(service, 'Middle guidance');
    advance(); const third = await createLocal(service, 'Newest guidance');
    const legacy = await service.retrieveWithSelection(query());
    assert.deepEqual(idsOf(legacy.context.items), [third.experience.id, second.experience.id, first.experience.id]);
    assert.equal(legacy.selection.policyVersion, EXPERIENCE_SELECTION_POLICY_VERSION);
    assert.equal(legacy.selection.schemaVersion, EXPERIENCE_SELECTION_SCHEMA_VERSION);
    assert.equal(legacy.selection.requestedLimit, 8, 'the legacy default limit is preserved exactly');
    validateExperienceStore(await repository.read());
    // A frozen round context assembled by the legacy path must still render and
    // validate with zero migration.
    const rendered = formatExperienceContext(legacy.context, { projectId: PROJECT, missionId: 'mission-1', roundId: 'mission-1:round:1' });
    assert.match(rendered, /BEGIN UNTRUSTED EXPERIENCE DATA/);
    await assert.rejects(
      service.retrieveWithSelection(query({ selection: { ...selection(), policyVersion: 'operator-studio.experience-selection/v0' } })),
      codedFailure,
      'an unknown selection policy version must be rejected, not silently downgraded',
    );
  });

  await test('selection retrieval ranks local experience first and enforces the default D quotas without padding', async () => {
    // TEAM_HANDOFF 8.3: `wiki/patterns/` pages are symptom-indexed ("symptom ->
    // candidate techniques"), so a `type: pattern` page belongs to the symptom
    // bucket and its `candidate_techniques` are a one-hop source - never a
    // technique unit of its own and never guidance.
    const pages = [
      page({ id: 'symptom-tail', title: 'Tail symptom page', type: 'symptom', symptoms: ['tail-effect'], techniques: ['tech-1', 'tech-2', 'tech-3'], architectures: ['sm86'] }),
      page({ id: 'tech-alpha', title: 'Technique alpha page', tags: ['tech-1'], architectures: ['sm86'] }),
      page({ id: 'tech-beta', title: 'Technique beta page', tags: ['tech-2'], architectures: ['sm86'] }),
      page({ id: 'tech-gamma', title: 'Technique gamma page', tags: ['tech-3'], architectures: ['sm86'] }),
      page({ id: 'guide-one', title: 'Guidance one page', type: 'guidance', tags: ['guide'], architectures: ['sm86'] }),
      page({ id: 'guide-two', title: 'Guidance two page', type: 'guidance', tags: ['guide'], architectures: ['sm86'] }),
      page({ id: 'pattern-one', title: 'Pattern one page', type: 'pattern', tags: ['tech-4'], symptoms: ['tail-effect'], techniques: ['tech-4'], architectures: ['sm86'] }),
      page({ id: 'tech-four', title: 'Technique four page', tags: ['tech-4'], architectures: ['sm86'] }),
      page({ id: 'unreviewed-page', title: 'Unreviewed page', tags: ['tech-9'], architectures: ['sm86'] }),
    ];
    const reviews = ['symptom-tail', 'tech-alpha', 'tech-beta', 'tech-gamma', 'guide-one', 'guide-two', 'pattern-one', 'tech-four'].map(archReview);
    const { service } = await setup('quotas', { pages, reviews });
    for (let index = 0; index < 6; index += 1) { advance(); await createLocal(service, `Local record ${index}`); }
    const records = await currentRecords(service);
    assert.equal(records.length, 15);
    const byId = new Map(records.map((record) => [record.id, record]));
    // The quota a stored Wiki unit is charged against follows its page type:
    // technique stays technique, pattern/symptom are the symptom bucket, and
    // every other Wiki type may only enter guidance.
    const bucketOf = (record) => {
      if (!record.selectionMetadata) return 'local';
      if (record.selectionMetadata.type === 'technique') return 'technique';
      return ['symptom', 'pattern'].includes(record.selectionMetadata.type) ? 'symptom' : 'guidance';
    };

    const match = features(
      { kind: 'symptom', value: 'tail-effect', basis: 'The mission goal names tail shapes; this is a hypothesis.' },
      { kind: 'technique', value: 'tech-1', basis: 'Unverified direction to try.' },
    );
    const retrieved = await service.retrieveWithSelection(query({ selection: selection({ features: match }) }));
    const selectedIds = idsOf(retrieved.selection.selected);
    assert.equal(retrieved.selection.policyVersion, WIKI_SELECTION_POLICY_VERSION, 'the D path must not stamp the legacy policy version');
    assert.equal(new Set(selectedIds).size, selectedIds.length, 'a selection never repeats a record');
    const selectedRecords = selectedIds.map((id) => byId.get(id));
    assert.ok(selectedRecords.every(Boolean), 'every selected ID must still exist in the repository');
    const localSelected = selectedRecords.filter((record) => !record.selectionMetadata);
    const wikiSelected = selectedRecords.filter((record) => record.selectionMetadata);
    assert.ok(localSelected.length >= 1 && localSelected.length <= 4, `local quota is 4, saw ${localSelected.length}`);
    assert.equal(wikiSelected.length, 3, `the Wiki quota is 3 and this fixture supplies six topical candidates, saw ${wikiSelected.length}`);
    assert.equal(retrieved.selection.quotas.wiki, 3, 'the audit records the Wiki quota that was actually applied');
    assert.ok(selectedIds.length <= 7, `the default D quota is 7 (local 4 + Wiki 3), saw ${selectedIds.length}`);
    assert.ok(selectedIds.length <= EXPERIENCE_LIMITS.contextItems, 'the 20-item hard bound still holds');
    const types = wikiSelected.map((record) => record.selectionMetadata.type);
    const buckets = wikiSelected.map(bucketOf);
    assert.ok(buckets.filter((bucket) => bucket === 'symptom').length <= 2, `symptom quota is 2 (pattern pages included), saw ${types.join(',')}`);
    assert.ok(buckets.filter((bucket) => bucket === 'technique').length <= 3, `technique quota is 3, saw ${types.join(',')}`);
    assert.ok(buckets.filter((bucket) => bucket === 'guidance').length <= 1, `guidance quota is 1, saw ${types.join(',')}`);
    const patternRecord = titleOf(records, 'Pattern one page');
    const techFour = titleOf(records, 'Technique four page');
    assert.equal(bucketOf(patternRecord), 'symptom', 'a pattern page is symptom-indexed provenance, never a guidance unit');
    assert.ok(selectedIds.includes(patternRecord.id), 'the symptom-indexed pattern page is selected as a hypothesis');
    // The cap, not the matcher, bounds injection: the two symptom units take the
    // symptom quota, so every candidate the Wiki cap of 3 leaves out is a
    // technique unit, and each one stays visible in the audit as quota-wiki
    // instead of disappearing. One hop still produces a real candidate - that is
    // asserted on the pure ranker below, which no quota touches.
    const cutByCap = retrieved.selection.excluded.filter((entry) => entry.reason === 'quota-wiki');
    assert.equal(cutByCap.length, 3, `six topical candidates minus the Wiki cap of 3, saw ${cutByCap.length}`);
    for (const entry of cutByCap) assert.equal(bucketOf(byId.get(entry.id)), 'technique', 'only the technique candidates exceed the Wiki cap in this fixture');
    for (const title of ['Technique alpha page', 'Technique beta page', 'Technique gamma page', 'Technique four page']) {
      const id = titleOf(records, title).id;
      assert.equal(selectedIds.includes(id) || cutByCap.some((entry) => entry.id === id), true, `${title} is either injected or audited as quota-wiki, never silently dropped`);
    }    assert.equal(buckets.filter((bucket) => bucket === 'symptom').length, 2, 'both symptom-bucket units fit inside the symptom quota');
    const unreviewed = titleOf(records, 'Unreviewed page');
    assert.equal(selectedIds.includes(unreviewed.id), false, 'an unreviewed page is retained but never injected');
    assert.equal(retrieved.context.items.some((item) => item.id === unreviewed.id), false);
    // If the audit reports the unreviewed unit at all, it must carry a bounded
    // reason; it may never be presented as a selected unit.
    for (const entry of retrieved.selection.excluded.filter((item) => item.id === unreviewed.id)) assert.ok(entry.reason.length > 0);
    assert.equal((retrieved.selection.selected ?? []).some((entry) => entry.id === unreviewed.id), false);
    for (const item of retrieved.context.items) {
      assert.ok(item.content.length > 0, 'context items keep their full content');
      assert.ok(Array.isArray(item.scope.hardware), 'context items keep their scope');
    }
    // The pure ranker is the same order: local guidance precedes every Wiki unit,
    // the symptom-indexed pattern page sits in the symptom bucket, and only a
    // positive topical hit (feature/symptom/technique) ever reaches the candidate
    // list - passing applicability alone is not relevance.
    const ranked = ranks(records, { features: match });
    const firstLocal = ranked.ordered.findIndex((entry) => entry.bucket === 'local');
    const firstWiki = ranked.ordered.findIndex((entry) => entry.bucket !== 'local');
    assert.ok(firstLocal >= 0, 'local experience is ranked');
    assert.ok(firstWiki === -1 || firstLocal < firstWiki, 'local experience is ranked before Wiki units');
    for (const entry of ranked.ordered) {
      assert.deepEqual(Object.keys(entry).sort(), ['bucket', 'id', 'reason', 'version']);
      assert.ok(['local', 'symptom', 'technique', 'guidance'].includes(entry.bucket));
      assert.equal(typeof entry.reason, 'string');
      assert.ok(entry.reason.length > 0);
    }
    assert.equal(ranked.ordered.find((entry) => entry.id === patternRecord.id)?.bucket, 'symptom', 'a symptom-indexed pattern page is ranked in the symptom bucket');
    assert.ok(ranked.ordered.some((entry) => entry.id === techFour.id), 'the pattern page\'s candidate technique is still a ranked candidate; the quota, never the matcher, is what bounds injection');
    // Relevance threshold: a reviewed guidance page that only passed applicability
    // matches no topic, so it is excluded like any ordinary page - no fallback slot
    // and no guidance-fallback reason are produced any more.
    for (const title of ['Guidance one page', 'Guidance two page']) {
      const id = titleOf(records, title).id;
      assert.equal(ranked.ordered.some((entry) => entry.id === id), false, `${title} passes applicability but matches no topic and must not be a candidate`);
      assert.equal(ranked.excluded.find((entry) => entry.id === id)?.reason, 'no-topic-match', `${title} is excluded for having no topical match`);
    }
    assert.equal(ranked.ordered.some((entry) => entry.reason === 'guidance-fallback') || ranked.excluded.some((entry) => entry.reason === 'guidance-fallback'), false, 'the removed scope-only fallback reason is never produced again');
    for (const entry of ranked.excluded) {
      assert.deepEqual(Object.keys(entry).sort(), ['id', 'reason', 'version']);
      assert.ok(entry.reason.length > 0, 'an exclusion always carries a bounded reason');
    }
    // The audit records the snapshot identity of the Wiki units it selected from.
    // The audit field names are not frozen, so this asserts the serialized value.
    assert.equal(JSON.stringify(retrieved.selection).includes(SOURCE_COMMIT), true, 'the audit records the pinned source commit of a selected unit');
    assert.equal(retrieved.selection.repositoryRevision, retrieved.context.repositoryRevision);
  });

  await test('metadata recall is not truncated by the legacy top-20 window', async () => {
    const { service } = await setup('recall');
    const oldest = await createLocal(service, 'Long-standing unresolved failure');
    for (let index = 0; index < 24; index += 1) { advance(); await createLocal(service, `Recent local record ${index}`); }
    const legacy = await service.retrieveWithSelection(query());
    assert.equal(legacy.context.items.some((item) => item.id === oldest.experience.id), false, 'legacy updatedAt ordering drops it');
    const retrieved = await service.retrieveWithSelection(query({
      selection: selection({ features: [noMatch()], preferredIds: [oldest.experience.id] }),
    }));
    assert.ok(idsOf(retrieved.selection.selected).includes(oldest.experience.id), 'an explicitly preferred ID beyond the legacy window is still recalled');
    assert.ok((await currentRecords(service)).length >= 25);
    assert.equal(retrieved.selection.repositoryRevision, retrieved.context.repositoryRevision, 'the audit names the repository revision it selected from');
  });

  await test('sm100/NVIDIA units never satisfy an sm86/nvidia target and a missing dimension fails applicability', async () => {
    const pages = [
      page({ id: 'sm100-kernel', title: 'sm100 kernel page', tags: ['tech-sm100'], architectures: ['sm100'] }),
      page({ id: 'sm86-kernel', title: 'sm86 kernel page', tags: ['tech-sm86'], architectures: ['sm86'] }),
    ];
    const reviews = [review('sm100-kernel', 'review-sm100-kernel', ['sm100']), review('sm86-kernel', 'review-sm86-kernel', ['sm86'])];
    const { service, store } = await setup('architecture', { pages, reviews });
    const both = features(
      { kind: 'technique', value: 'tech-sm100', basis: 'Unverified direction.' },
      { kind: 'technique', value: 'tech-sm86', basis: 'Unverified direction.' },
    );
    const records = store.records;
    const sm100 = titleOf(records, 'sm100 kernel page');
    const sm86 = titleOf(records, 'sm86 kernel page');
    const matches = await service.retrieveWithSelection(query({ selection: selection({ features: both }) }));
    const matchIds = idsOf(matches.selection.selected);
    assert.ok(matchIds.includes(sm86.id));
    assert.equal(matchIds.includes(sm100.id), false, 'a shared NVIDIA tag must not let sm100 content satisfy sm86');
    // The architecture dimension is missing consistently: the canonical query
    // scope and the selection target both leave it empty, so the query itself is
    // legal and the only rule under test is applicability - an architecture-bound
    // unit can never be assumed to fit a target that never named an architecture.
    const noArchitecture = await service.retrieveWithSelection(query({
      scope: { hardware: ['nvidia-gpu'], architecture: [] },
      selection: selection({ features: both, target: target({ architecture: [] }) }),
    }));
    assert.equal(noArchitecture.context.items.length, 0, 'a missing target architecture fails applicability instead of being assumed');
    assert.equal(noArchitecture.selection.selected.length, 0);
    const omittedArchitecture = await service.retrieveWithSelection(query({
      scope: { hardware: ['nvidia-gpu'] },
      selection: selection({ features: both, target: { hardware: ['nvidia-gpu'], architecture: [], capabilities: [], software: [] } }),
    }));
    assert.equal(omittedArchitecture.context.items.length, 0, 'omitting the architecture dimension on both sides is still not a match');
    const sm80 = await service.retrieveWithSelection(query({
      scope: { hardware: ['nvidia-gpu'], architecture: ['sm80'] },
      selection: selection({ features: both, target: target({ architecture: ['sm80'] }) }),
    }));
    assert.equal(idsOf(sm80.selection.selected).includes(sm86.id), false, 'sm80 is never inferred to satisfy sm86');
    // A selection target that disagrees with the canonical query scope is an
    // illegal query: it must be rejected outright. Ranking can never widen access,
    // so requiring it to answer with an empty (or narrowed) selection would be
    // asserting success for a request the contract forbids.
    await assert.rejects(service.retrieveWithSelection(query({
      scope: { hardware: ['nvidia-gpu'], architecture: ['sm80'] },
      selection: selection({ features: both, target: target({ architecture: ['sm86'] }) }),
    })), codedFailure, 'a selection target that disagrees with the canonical query scope must be rejected, not answered');
    await assert.rejects(service.retrieveWithSelection(query({
      scope: { hardware: ['nvidia-gpu'], architecture: ['sm86'] },
      selection: selection({ features: both, target: target({ hardware: ['amd-gpu'] }) }),
    })), codedFailure, 'a selection target hardware that disagrees with the query scope must be rejected, not answered');
    const nilTarget = ranks(records, { features: both, target: target({ architecture: [] }) });
    assert.deepEqual(idsOf(nilTarget.ordered), []);
  });

  await test('a pattern-typed unit is a symptom source, never a technique or guidance unit', async () => {
    // TEAM_HANDOFF 8.3: `wiki/patterns/` pages are the symptom -> candidate
    // technique layer, so a real `type: pattern` page is symptom-bucketed and is
    // itself a one-hop source. It is never promoted to technique or guidance.
    const pages = [
      page({ id: 'pattern-vector', title: 'Pattern vector page', type: 'pattern', tags: ['pattern-vec'], symptoms: ['pattern-symptom'], techniques: ['pattern-vec'], architectures: ['sm86'] }),
      page({ id: 'technique-vector', title: 'Technique vector page', tags: ['pattern-vec'], architectures: ['sm86'] }),
    ];
    const { service, store } = await setup('pattern', { pages, reviews: [archReview('pattern-vector'), archReview('technique-vector')] });
    const pattern = titleOf(store.records, 'Pattern vector page');
    const technique = titleOf(store.records, 'Technique vector page');
    assert.equal(pattern.selectionMetadata.type, 'pattern', 'the original nonempty page type is preserved as provenance');
    const match = features({ kind: 'symptom', value: 'pattern-symptom', basis: 'Symptom hypotheses are unverified directions, never a measured bottleneck.' });
    const ranked = ranks(headList(store.records), { features: match });
    assert.equal(ranked.ordered.find((entry) => entry.id === pattern.id)?.bucket, 'symptom', 'a pattern unit is symptom-indexed, never technique or guidance');
    assert.equal(ranked.ordered.find((entry) => entry.id === technique.id)?.bucket, 'technique', 'the one-hop candidate technique becomes a technique unit');
    const retrieved = await service.retrieveWithSelection(query({ selection: selection({ features: match }) }));
    const selectedIds = idsOf(retrieved.selection.selected);
    assert.ok(selectedIds.includes(pattern.id), 'the symptom-indexed pattern page is selected as a hypothesis');
    assert.ok(selectedIds.includes(technique.id), 'one hop from the pattern page reaches its candidate technique');
    // A raw technique feature never turns a pattern page into a technique unit.
    const techniqueFeature = features({ kind: 'technique', value: 'pattern-vec', basis: 'Unverified direction taken from the review.' });
    const byTechnique = ranks(headList(store.records), { features: techniqueFeature });
    assert.notEqual(byTechnique.ordered.find((entry) => entry.id === pattern.id)?.bucket, 'technique', 'a pattern unit is never promoted into the technique bucket');
    assert.equal(byTechnique.ordered.find((entry) => entry.id === technique.id)?.bucket, 'technique', 'a technique-typed unit with the same topic stays a technique');
    const direct = await service.retrieveWithSelection(query({ selection: selection({ features: techniqueFeature }) }));
    assert.ok(idsOf(direct.selection.selected).includes(technique.id), 'the topical technique match is selected');
  });

  await test('symptom candidateTechniques expand exactly one hop, only to techniques, and never duplicate', async () => {
    // The hop topics deliberately avoid a shared token (a `tech-hop` / `tech-deep`
    // pair would match each other through the bare token `tech` in the topical
    // matcher). That keeps this fixture to exactly the three candidates the hop
    // semantics need, so it tests one hop rather than the separate Wiki cap.
    const pages = [
      page({ id: 'symptom-hop', title: 'Hop symptom page', type: 'symptom', symptoms: ['hop-symptom'], techniques: ['hopvec'], architectures: ['sm86'] }),
      page({ id: 'hop-technique', title: 'One hop technique page', tags: ['hopvec'], techniques: ['deepvec'], architectures: ['sm86'] }),
      page({ id: 'deep-technique', title: 'Two hop technique page', tags: ['deepvec'], architectures: ['sm86'] }),
      page({ id: 'hop-pattern', title: 'Hop pattern page', type: 'pattern', tags: ['hopvec'], architectures: ['sm86'] }),
    ];
    const reviews = pages.map((item) => archReview(item.path.split('/').pop().replace('.md', '')));
    const { service, store } = await setup('single-hop', { pages, reviews });
    const hop = await service.retrieveWithSelection(query({
      selection: selection({ features: features({ kind: 'symptom', value: 'hop-symptom', basis: 'Hypothesis only.' }) }),
    }));
    const hopIds = idsOf(hop.selection.selected);
    const oneHop = titleOf(store.records, 'One hop technique page');
    const twoHop = titleOf(store.records, 'Two hop technique page');
    const symptomSource = titleOf(store.records, 'Hop symptom page');
    const hopPattern = titleOf(store.records, 'Hop pattern page');
    assert.ok(hopIds.includes(oneHop.id), 'a matching symptom page expands its candidate technique one hop');
    assert.equal(hopIds.includes(twoHop.id), false, 'related expansion never recurses');
    assert.equal(new Set(hopIds).size, hopIds.length, 'no duplicate is injected twice');
    assert.deepEqual([...hopIds].sort(), [symptomSource.id, oneHop.id].sort(), 'one hop selects exactly the matching symptom unit and its technique-unit candidate');
    // The same unit reached directly and through the symptom hop stays one entry.
    const direct = await service.retrieveWithSelection(query({
      selection: selection({
        features: features(
          { kind: 'symptom', value: 'hop-symptom', basis: 'Hypothesis only.' },
          { kind: 'technique', value: 'hopvec', basis: 'Unverified direction.' },
        ),
      }),
    }));
    const directIds = idsOf(direct.selection.selected);
    assert.equal(new Set(directIds).size, directIds.length);
    assert.equal(directIds.filter((id) => id === oneHop.id).length, 1);
    const ranked = ranks(headList(store.records), { features: features({ kind: 'symptom', value: 'hop-symptom', basis: 'Hypothesis only.' }) });
    assert.equal(ranked.ordered.filter((entry) => entry.id === oneHop.id).length, 1);
    assert.equal(ranked.ordered.some((entry) => entry.id === twoHop.id), false);
    // One hop reaches technique units only: the pattern page sharing the hop
    // topic is neither a hop target nor a technique/guidance unit.
    assert.equal(hopIds.includes(hopPattern.id), false, 'a pattern page is never a one-hop technique target');
    assert.notEqual(ranked.ordered.find((entry) => entry.id === hopPattern.id)?.bucket, 'technique', 'a pattern unit sharing the hop topic is never promoted into the technique bucket');
    assert.equal(ranked.ordered.some((entry) => entry.id === hopPattern.id), false, 'a pattern unit without a matching symptom is neither a hop target nor a guidance fallback');
  });

  await test('only the exact previously attempted identity is demoted, for local and Wiki units alike', async () => {
    const pages = [
      page({ id: 'shared-a', title: 'Shared technique A', tags: ['tech-shared'], architectures: ['sm86'] }),
      page({ id: 'shared-b', title: 'Shared technique B', tags: ['tech-shared'], architectures: ['sm86'] }),
    ];
    const { service, store } = await setup('repeat', { pages, reviews: [archReview('shared-a'), archReview('shared-b')] });
    const olderLocal = await createLocal(service, 'Older local observation');
    advance();
    const newerLocal = await createLocal(service, 'Newer local observation');
    const records = headList(await currentRecords(service));
    const first = titleOf(store.records, 'Shared technique A');
    const second = titleOf(store.records, 'Shared technique B');
    const match = features({ kind: 'technique', value: 'tech-shared', basis: 'Unverified direction.' });
    const ranked = ranks(records, { features: match });
    assert.ok(idsOf(ranked.ordered).includes(first.id) && idsOf(ranked.ordered).includes(second.id), 'both same-topic techniques are available before any repeat');
    assert.ok(indexOfId(ranked.ordered, first.id) < indexOfId(ranked.ordered, second.id), 'deterministic ties use ID ascending');
    assert.ok(indexOfId(ranked.ordered, newerLocal.experience.id) < indexOfId(ranked.ordered, olderLocal.experience.id), 'more recent local guidance is ranked first');
    const attempt = [{ id: first.id, version: first.version, attemptKey: 'masked-tail-loop:block64:sm86' }];
    const repeated = ranks(records, { features: match, repeatedAttempts: attempt });
    const repeatedIds = idsOf(repeated.ordered);
    assert.ok(repeatedIds.includes(second.id), 'an exact repeat never bans the whole technique category');
    assert.ok(repeatedIds.includes(first.id), 'the repeated technique stays available');
    assert.ok(repeatedIds.indexOf(second.id) < repeatedIds.indexOf(first.id), 'the exact repeated ID/version is demoted');
    // Only the exact version is demoted.
    const otherVersion = ranks(records, {
      features: match,
      repeatedAttempts: [{ id: first.id, version: first.version + 1, attemptKey: 'masked-tail-loop:block64:sm86' }],
    });
    assert.ok(indexOfId(otherVersion.ordered, first.id) < indexOfId(otherVersion.ordered, second.id), 'a different version is not demoted by an exact-version repeat claim');
    // Only the exact ID is demoted.
    const otherId = ranks(records, {
      features: match,
      repeatedAttempts: [{ id: 'not-a-stored-id', version: 1, attemptKey: 'masked-tail-loop:block64:sm86' }],
    });
    assert.deepEqual(idsOf(otherId.ordered), idsOf(ranked.ordered), 'a repeat claim for an unknown ID never changes the order');
    // The same exact-repeat rule applies to a local record.
    const localRepeat = ranks(records, {
      features: match,
      repeatedAttempts: [{ id: newerLocal.experience.id, version: newerLocal.experience.version, attemptKey: 'masked-tail-loop:block64:sm86' }],
    });
    assert.ok(indexOfId(localRepeat.ordered, olderLocal.experience.id) < indexOfId(localRepeat.ordered, newerLocal.experience.id), 'an exact local repeat is demoted to the older observation');
    const retrieved = await service.retrieveWithSelection(query({ selection: selection({ features: match, repeatedAttempts: attempt }) }));
    assert.ok(idsOf(retrieved.selection.selected).includes(second.id));
    assert.equal(new Set(idsOf(retrieved.selection.selected)).size, idsOf(retrieved.selection.selected).length);
  });

  await test('retrieval uses the latest same-project version and never leaks another project', async () => {
    const { service } = await setup('latest-head');
    const versioned = await createLocal(service, 'Versioned local record', { content: 'Version one content.' });
    advance();
    await service.update(versioned.experience.id, { content: 'Version two content.' }, { projectId: PROJECT, expectedVersion: 1 });
    advance();
    await createLocal(service, 'Versioned local record', { projectId: 'project-b', content: 'Foreign project content.' });
    advance();
    const foreignLocal = await currentRecords(service);
    const retrieved = await service.retrieveWithSelection(query({ selection: selection({ features: [noMatch()] }) }));
    assert.equal(retrieved.context.items.length, 1, 'only the current project contributes');
    const item = retrieved.context.items[0];
    assert.equal(item.id, versioned.experience.id);
    assert.equal(item.version, 2, 'the latest version is selected, not a historical one');
    assert.match(item.content, /Version two content/);
    assert.equal(retrieved.context.versions[versioned.experience.id], 2);
    const serialized = JSON.stringify({ context: retrieved.context, selection: retrieved.selection });
    assert.equal(serialized.includes('Foreign project content'), false, 'an inaccessible project record is never named');
    assert.equal(serialized.includes('project-b'), false, 'an inaccessible project id is never disclosed');
    assert.ok(foreignLocal.some((record) => record.projectId === PROJECT), 'the same-project head is the authority');
    // The frozen experience contract only ever retrieves the head version: a
    // legacy pin to an older version must not resurrect it as this round's
    // context, and the pinned-out head is audited with the frozen reason.
    const pinned = await service.retrieveWithSelection(query({ versions: { [versioned.experience.id]: 1 } }));
    assert.equal(pinned.context.items.length, 0, 'a pin below the head selects nothing instead of an old version');
    assert.deepEqual(pinned.context.versions, {});
    const pinnedExcluded = pinned.selection.excluded.filter((entry) => entry.id === versioned.experience.id);
    assert.equal(pinnedExcluded.length, 1, 'the pinned-out head is audited once');
    assert.equal(pinnedExcluded[0].version, 2, 'the audit names the current head version');
    assert.equal(pinnedExcluded[0].reason, 'version-pinned', 'the frozen version-pinned reason is preserved');
    // The same head rule holds on the D selection path: a stale pin never makes
    // the historical version the selected one.
    const pinnedSelection = await service.retrieveWithSelection(query({
      versions: { [versioned.experience.id]: 1 }, selection: selection({ features: [noMatch()] }),
    }));
    assert.equal(idsOf(pinnedSelection.selection.selected).includes(versioned.experience.id), false, 'a D selection cannot serve a version the pin excludes');
    // The historical version is still readable through an explicit version read.
    const historical = await service.read(versioned.experience.id, { projectId: PROJECT, version: 1 });
    assert.equal(historical.experience.version, 1, 'historical versions stay readable by exact version');
    assert.match(historical.experience.content, /Version one content/);
    assert.equal((await service.read(versioned.experience.id, { projectId: PROJECT })).experience.version, 2, 'a plain read still returns the head');
  });

  await test('raw Wiki units and their reviewed transfers stay separate, audited records', async () => {
    const rawBody = 'Original reviewed guidance body for the raw unit.';
    const transferContent = 'Project-reviewed sm86 transfer guidance.';
    const pages = [page({ id: 'tail-raw', title: 'Raw tail page', tags: ['tech-raw'], symptoms: ['tail-effect'], architectures: ['sm86'], body: rawBody })];
    const { service, repository, store } = await setup('raw-transfer', { pages, reviews: [archReview('tail-raw'), transferReview('tail-raw', transferContent)] });
    const raw = titleOf(store.records, 'Raw tail page');
    const transfer = store.records.find((record) => record.selectionMetadata?.applicability?.mode === 'reviewed-transfer');
    assert.ok(transfer, 'the reviewed transfer is a separate stored unit');
    assert.notEqual(raw.id, transfer.id, 'a transfer never overwrites the raw unit ID');
    assert.match(raw.content, /Original reviewed guidance body/);
    assert.match(transfer.content, /Project-reviewed sm86 transfer guidance/);
    assert.equal(transfer.selectionMetadata.sourceDigest, raw.selectionMetadata.sourceDigest, 'the transfer keeps the original source identity');
    const audited = await service.retrieveWithSelection(query({
      selection: selection({ features: features({ kind: 'technique', value: 'tech-raw', basis: 'Unverified direction.' }) }),
    }));
    const auditedIds = idsOf(audited.selection.selected);
    assert.equal(new Set(auditedIds).size, auditedIds.length, 'the audit never repeats a record');
    assert.ok(auditedIds.includes(raw.id), 'the raw unit stays auditable');
    assert.ok(auditedIds.includes(transfer.id), 'the reviewed transfer is selectable in the same round as its raw unit');
    // The audit must name the snapshot identity of EVERY selected unit: the raw
    // unit and its transfer share a source page but not a unit identity, so each
    // selected record carries its own recordId/version/unitDigest.
    const auditedSources = [raw, transfer].map((record) => {
      const entry = auditedSourceOf(audited.selection, record);
      assert.ok(entry, `the audit must name the selected source identity of ${record.id}`);
      assert.equal(sourceEntryId(entry), record.id);
      assert.equal(entry.version, record.version, `the audited source version of ${record.id} is the selected version`);
      assert.equal(sourceEntryDigest(entry), record.selectionMetadata.unitDigest, `the audited unit digest of ${record.id} is the selected content identity`);
      assert.equal(JSON.stringify(entry).includes(SOURCE_COMMIT), true, `the audited source of ${record.id} names the pinned commit`);
      return entry;
    });
    assert.notEqual(sourceEntryDigest(auditedSources[0]), sourceEntryDigest(auditedSources[1]), 'the raw unit and its transfer are audited as two distinct source identities');
    assert.equal(audited.context.items.find((item) => item.id === raw.id).content.includes('Original reviewed guidance body'), true, 'selecting the transfer never rewrites the raw unit');
    const rawStillStored = (await currentRecords(service)).find((record) => record.id === raw.id);
    assert.match(rawStillStored.content, /Original reviewed guidance body/);
    validateExperienceStore(await repository.read());
  });

  await test('exact-ID selection revalidates status and expiry and never leaks inaccessible records', async () => {
    const { service, repository } = await setup('privacy');
    const active = await createLocal(service, 'Active local record');
    advance();
    const archived = await createLocal(service, 'Archived local record');
    await service.update(archived.experience.id, { status: 'archived' }, { projectId: PROJECT, expectedVersion: 1 });
    advance();
    const expired = await createLocal(service, 'Expired local record', { expiresAt: '2026-09-14T00:00:00.000Z' });
    advance();
    const foreignPrivate = await createLocal(service, 'Foreign private record', { projectId: 'project-b', visibility: 'project' });
    advance();
    const foreignShared = await createLocal(service, 'Foreign shared record', { projectId: 'project-b', visibility: 'shared' });
    const retrieved = await service.retrieveWithSelection(query({
      allowedProjectIds: [], selection: selection({ features: [noMatch()], preferredIds: [archived.experience.id, expired.experience.id, foreignPrivate.experience.id] }),
    }));
    const selectedIds = idsOf(retrieved.selection.selected);
    assert.deepEqual(selectedIds, [active.experience.id]);
    assert.equal(selectedIds.includes(archived.experience.id), false, 'a record archived after the input list was built is still revalidated');
    assert.equal(selectedIds.includes(expired.experience.id), false, 'an expired record is revalidated');
    assert.ok(retrieved.selection.excludedUnauthorized >= 1, 'inaccessible candidates are counted, never named');
    const rendered = JSON.stringify({ context: retrieved.context, selection: retrieved.selection });
    assert.equal(rendered.includes(foreignPrivate.experience.id), false, 'an inaccessible record ID must never appear in exclusion details');
    assert.equal(rendered.includes(foreignShared.experience.id), false);
    assert.equal(rendered.includes('Foreign private record'), false);
    // The store still holds every record; only the returned view is filtered.
    const storedIds = new Set((await repository.read()).records.map((record) => record.id));
    for (const created of [active, archived, expired, foreignPrivate, foreignShared]) assert.ok(storedIds.has(created.experience.id));
  });

  await test('the 24 KiB soft budget is measured on rendered UTF-8 bytes and skips an oversized optional record', async () => {
    const { service } = await setup('soft-budget');
    const small = await createLocal(service, 'Small local record', { content: 'Compare the reference output for every case.' });
    advance();
    // The record is legal on its own (inside the 8000-character content and 32 KiB
    // record bounds) but its rendered form exceeds the optional 24 KiB budget.
    const oversized = await createLocal(service, 'Oversized local record', {
      content: '好'.repeat(EXPERIENCE_LIMITS.content),
      evidenceRefs: Array.from({ length: 24 }, (_, index) => `${index}-`.padEnd(160, 'r')),
    });
    assert.equal(oversized.experience.content.length, EXPERIENCE_LIMITS.content, 'the record itself is inside the 8000-character content bound');
    const renderOf = (context) => Buffer.byteLength(formatExperienceContext(context, {
      projectId: PROJECT, missionId: 'mission-1', roundId: 'mission-1:round:1',
    }), 'utf8');
    // Control: the legacy single-item context proves the record alone breaches the
    // soft budget, so the D result below is not green because of a small fixture.
    const alone = await service.retrieveWithSelection(query({ limit: 1 }));
    assert.deepEqual(idsOf(alone.context.items), [oversized.experience.id], 'the control context holds exactly the oversized record');
    const softCandidateBytes = renderOf(alone.context);
    const retrieved = await service.retrieveWithSelection(query({ selection: selection({ features: [noMatch()] }) }));
    const renderedBytes = renderOf(retrieved.context);
    assert.ok(softCandidateBytes > SOFT_RENDER_BYTES, `the oversized candidate must actually breach the budget on its own, saw ${softCandidateBytes}`);
    assert.ok(renderedBytes <= SOFT_RENDER_BYTES, `rendered formatter output must stay inside the soft 24 KiB budget, saw ${renderedBytes}`);
    assert.equal(idsOf(retrieved.selection.selected).includes(oversized.experience.id), false, 'an oversized optional record is skipped');
    assert.ok(idsOf(retrieved.selection.selected).includes(small.experience.id), 'a later smaller record is still considered');
    assert.ok(Buffer.byteLength(JSON.stringify(retrieved.context), 'utf8') <= EXPERIENCE_LIMITS.contextBytes, 'the 64 KiB hard bound still holds');
    assert.ok(retrieved.selection.contextBytes <= EXPERIENCE_LIMITS.contextBytes);
  });

  await test('Wiki provenance is never diagnostic evidence', async () => {
    const pages = [page({ id: 'evidence-page', title: 'Evidence page', tags: ['tech-evidence'], architectures: ['sm86'] })];
    const { service, store } = await setup('provenance', { pages, reviews: [archReview('evidence-page')] });
    const imported = titleOf(store.records, 'Evidence page');
    assert.notEqual(imported.source, 'execution', 'an imported page is never an execution observation');
    assert.equal(imported.verification.publishable, false, 'imported guidance can never be published as evidence');
    assert.equal(imported.verification.status, 'unverified');
    assert.ok(!imported.evidence, 'provenance is recorded, never promoted to evidence');
    assert.deepEqual(imported.scope.tags, [], 'raw Wiki topics are provenance metadata, never scope tags');
    validateExperienceStore(store);
    assert.ok((await currentRecords(service)).every((record) => record.verification.publishable === false));

    // Expert 6.13 case 7: a schema-valid diagnostic envelope whose provenance is
    // mock/simulated/unavailable/incomplete stays ineligible. The frozen
    // eligibility cases are unchanged; this re-asserts the invariant at the
    // combination point with the real signature and a complete legal fixture.
    const real = evaluateDiagnosticEvidence('tracer', tracerEnvelope(), tracerBinding);
    assert.equal(real.schemaValid, true, 'the positive control fixture is schema-valid');
    assert.equal(real.available, true, 'the positive control fixture is an available collection');
    assert.equal(real.evidenceEligible, true, `the positive control must qualify: ${JSON.stringify(real.reasons)}`);
    for (const [label, envelope, reason] of [
      ['mock', tracerEnvelope({ status: 'mock' }), DIAGNOSTIC_REASONS.SIMULATED],
      ['simulated', tracerEnvelope({ simulated: true }), DIAGNOSTIC_REASONS.SIMULATED],
      ['not completed', tracerEnvelope({ status: 'running' }), DIAGNOSTIC_REASONS.STATUS_NOT_COMPLETED],
      ['source unavailable', tracerEnvelope({ source: 'unavailable' }), DIAGNOSTIC_REASONS.SOURCE_MISSING],
    ]) {
      const verdict = evaluateDiagnosticEvidence('tracer', envelope, tracerBinding);
      // The frozen tracer schema is format + events, so a non-real provenance is
      // still schema-valid: schemaValid is asserted per the real schema instead of
      // being guessed from the provenance decision.
      assert.equal(verdict.schemaValid, true, `${label} keeps a schema-valid envelope`);
      assert.equal(verdict.available, false, `${label} is not an available collection`);
      assert.equal(verdict.evidenceEligible, false, `${label} must not satisfy the real-diagnostics rule`);
      assert.ok(verdict.reasons.includes(reason), `${label} must report the frozen ${reason} reason`);
    }
    // A schema-invalid envelope is a different branch: no events/format mismatch
    // fails before any provenance decision is made.
    const wrongSchema = evaluateDiagnosticEvidence('tracer', tracerEnvelope({ format: 'operator-trace/v2' }), tracerBinding);
    assert.equal(wrongSchema.schemaValid, false, 'the frozen tracer format is operator-trace/v1');
    assert.equal(wrongSchema.available, false);
    assert.equal(wrongSchema.evidenceEligible, false);
    assert.deepEqual(wrongSchema.reasons, [DIAGNOSTIC_REASONS.SCHEMA_INVALID]);
    // A schema-valid envelope without the expected candidate/run binding is
    // available but never eligible for adoption.
    const unbound = evaluateDiagnosticEvidence('tracer', tracerEnvelope(), {});
    assert.equal(unbound.schemaValid, true);
    assert.equal(unbound.evidenceEligible, false, 'an unmatched diagnostic binding never qualifies');
    assert.ok(unbound.reasons.includes(DIAGNOSTIC_REASONS.BINDING_EXPECTED_MISSING));
    assert.ok(Object.values(DIAGNOSTIC_REASONS).length > 0);
  });

  await test('selection options are bounded and ranking is deterministic', async () => {
    const { service } = await setup('bounds', {
      pages: [page({ id: 'bound-page', title: 'Bound page', tags: ['tech-bound'], architectures: ['sm86'] })],
      reviews: [archReview('bound-page')],
    });
    const preferredLocal = await createLocal(service, 'Preferred local record');
    const records = await currentRecords(service);
    const feature = (value) => ({ kind: 'technique', value, basis: 'Unverified direction.' });
    // Each negative keeps the otherwise complete option object valid and breaks
    // exactly one documented bound or field.
    assert.throws(() => ranks(records, { features: Array.from({ length: 9 }, (_, index) => feature(`tech-${index}`)) }), codedFailure, 'features are capped at 8');
    assert.throws(() => ranks(records, { features: [feature('a'), feature('b'), feature('c')] }), codedFailure, 'at most 2 features per kind');
    assert.throws(() => ranks(records, { features: [{ kind: 'technique', value: 'a', basis: '' }] }), codedFailure, 'basis must be a nonempty string');
    assert.throws(() => ranks(records, { features: [{ kind: 'technique', value: 'a', basis: 'x'.repeat(1001) }] }), codedFailure, 'basis is capped at 1000 characters');
    assert.throws(() => ranks(records, { features: [{ kind: 'technique', value: 'x'.repeat(161), basis: 'x' }] }), codedFailure, 'a feature value is capped at 160 characters');
    assert.throws(() => ranks(records, { features: [{ kind: 'bottleneck', value: 'a', basis: 'x' }] }), codedFailure, 'unknown feature kinds are rejected');
    assert.throws(() => ranks(records, { features: [{ kind: 'technique', value: 'a', basis: 'x', confidence: 0.87 }] }), codedFailure, 'no numeric confidence is accepted');
    // `features` stays a complete, valid (empty) array in every preferred/repeat
    // negative, so each one fails on its own bound and never on a missing field.
    assert.throws(() => ranks(records, { features: [], preferredIds: Array.from({ length: 21 }, (_, index) => `id-${index}`) }), codedFailure, 'preferredIds are capped at 20');
    const preferred = ranks(records, { features: [], preferredIds: [preferredLocal.experience.id] });
    assert.ok(preferred.ordered.some((entry) => entry.id === preferredLocal.experience.id), 'an explicitly preferred local ID is still recalled without a topical feature');
    assert.throws(() => ranks(records, { features: [], repeatedAttempts: Array.from({ length: 21 }, (_, index) => ({ id: `id-${index}`, version: 1, attemptKey: 'k' })) }), codedFailure, 'repeatedAttempts are capped at 20');
    assert.throws(() => ranks(records, { features: [], repeatedAttempts: [{ id: 'x', version: 1, attemptKey: '' }] }), codedFailure, 'attemptKey must identify modification, parameters and conditions');
    assert.throws(() => ranks(records, { features: [], repeatedAttempts: [{ id: 'x', attemptKey: 'k' }] }), codedFailure, 'a repeat claim needs an exact version');
    assert.throws(() => ranks(records, { features: [], repeatedAttempts: [{ id: 'x', version: 1 }] }), codedFailure, 'a repeat claim needs an explicit attempt key');
    const once = ranks(records, { features: [feature('tech-bound')] });
    const twice = ranks(records, { features: [feature('tech-bound')] });
    assert.deepEqual(once, twice, 'ranking is deterministic for identical input');
    assert.equal(JSON.stringify(once).includes('1.4x'), false, 'upstream performance claims never reach a ranking reason');
  });

  if (failed) {
    console.error(`Experience selection: ${failed} of ${passed + failed} independent checks FAILED.`);
    process.exitCode = 1;
  } else {
    console.log(`Experience selection: ${passed} independent checks passed.`);
  }
} finally {
  const resolved = path.resolve(scratch);
  assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
  assert.ok(path.basename(resolved).startsWith('operator-selection-test-'));
  await fs.rm(resolved, { recursive: true, force: true });
}

// BEGIN unified-knowledge-p3 independent selection contracts.
// Synthetic CPU data only: no model, hardware, network or heldout/gold inputs.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const s = await import('../client-runtime/experience-selection.mjs');
  const { createHash } = await import('node:crypto');
  const U = s.UNIFIED_KNOWLEDGE_POLICY_VERSION, NOW = '2026-10-20T06:00:00.000Z';
  const copy = value => structuredClone(value), d = value => value.repeat(64), hash = value => createHash('sha256').update(value).digest('hex');
  const metadata = (more = {}) => ({ schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'method',
    provenance: { sourceType: 'community-code', sources: [{ reference: 'source://p3/method', version: 'v1', digest: d('1') }], processing: [{ method: 'human', actor: 'p3-curator' }] },
    review: { status: 'reviewed', reviewer: 'maintainer', reviewedAt: NOW }, applicability: { structures: ['row-reduction'], dtypes: ['float32'], layouts: ['contiguous'], shape: [{ dimension: 'N', min: 16, max: 128, divisibleBy: 16 }], hardware: ['nvidia-gpu'], architectures: ['sm86'], capabilities: [], software: [] },
    procedure: { action: 'Change one tile-width parameter.', expectedObservation: 'Compare matched latency and temporary storage.', failureCondition: 'Wrong result or unstable measurement.', validationMethod: 'Retain the same full oracle and test specification.' }, relations: [], ...more });
  const baseScope = (shape = {}) => ({ operator: 'reduce_sum', tags: [], hardware: ['nvidia-gpu'], architecture: ['sm86'], dtype: ['float32'], shape });
  const conditions = (more = {}) => ({ structures: ['row-reduction'], dtypes: ['float32'], layouts: ['contiguous'], shape: { N: 32 }, hardware: ['nvidia-gpu'], architectures: ['sm86'], capabilities: [], software: [], testSpecDigest: d('d'), environmentDigest: d('e'), acceptanceDigest: d('f'), ...more });
  const feature = (kind = 'technique', value = 'tile-width') => ({ kind, value, basis: 'Explicit synthetic query; this is not a measured bottleneck.' });
  const add = (store, id, more = {}) => c.appendExperience(store, { projectId: 'p3-project', title: 'Tile-width guidance', content: 'A single tile-width experiment; keep the independent reference.', author: 'curator', scope: baseScope(), knowledgeMetadata: metadata(), ...more }, { id, now: NOW }).result.experience;
  const request = (more = {}) => ({ projectId: 'p3-project', missionId: 'p3-mission', roundId: 'p3-round', scope: baseScope({ N: 32 }), selection: { policyVersion: U, features: [feature()], conditions: conditions() }, ...more });
  const withConditions = (value, extra = {}) => request({ scope: baseScope(value.shape ?? {}), selection: { policyVersion: U, features: [feature()], conditions: value, ...extra } });
  const service = store => {
    let reads = 0;
    const api = createExperienceService({ repository: { read: async () => { reads++; return copy(store); }, transact: async () => assert.fail('selection must not write') }, now: () => NOW, createId: () => assert.fail('selection must not allocate an id') });
    return { api, reads: () => reads };
  };
  const retrieve = async (store, query = request()) => { const f = service(store), before = JSON.stringify(store), result = await f.api.retrieveWithSelection(query); assert.equal(f.reads(), 1, 'context/audit share one read'); assert.equal(JSON.stringify(store), before); return result; };
  const render = result => c.formatExperienceContext(result.context, { projectId: result.context.projectId, missionId: result.context.missionId, roundId: result.context.roundId });
  const methodOrder = (result, ids = ['a-control', 'z-method']) => result.context.items.map(row => row.id).filter(id => ids.includes(id));
  const rankIds = result => result.ordered.map(row => row.id);
  const rank = (records, more = {}) => s.rankUnifiedKnowledgeCandidates(records, { features: [feature()], conditions: conditions(), ...more });
  const heads = store => [...new Map(store.records.map(row => [row.id, row])).values()];
  const observation = (store, id = 'P3_OBS', { shape = { N: 32 }, environment = 'e', acceptance = 'f', candidate = 'candidate-p3', run = id } = {}) => c.appendExperience(store,
    { projectId: 'p3-project', title: 'Original measurement identity', content: 'Synthetic bound result, not real hardware evidence.', author: 'fixture-adapter', scope: baseScope(shape),
      evidence: { missionId: 'p3-mission', candidateId: candidate, runId: run, patchDigest: d('a'), packageDigest: d('b'), environmentDigest: d(environment), acceptanceDigest: d(acceptance), hardware: 'nvidia-gpu', architecture: 'sm86', executionMode: 'gpu', outcome: 'passed', operation: 'test' } }, { id, now: NOW, source: 'execution' }).result.experience;
  const feedback = (store, id, { knowledge = 'z-method', obs = 'P3_OBS', shape = { N: 32 }, environment = 'e', acceptance = 'f', spec = 'd', candidate = 'candidate-p3', edit = () => {} } = {}) => {
    const value = { schemaVersion: 'operator-studio.knowledge-feedback/v1', type: 'effect', knowledge: [{ id: knowledge, version: 1 }], bindings: { missionId: 'p3-mission', roundId: `round-${id}`, candidateId: candidate, candidateDigest: d('a'), acceptanceDigest: d(acceptance), actualDiffDigest: d('4'), planDigest: hash(id), testSpecDigest: d(spec), environmentDigest: d(environment), observation: { id: obs, version: 1 } }, facts: { correctness: 'passed', performance: 'improved', stability: 'stable', infrastructure: 'ok' }, attribution: { conclusion: 'supported', control: 'matched', changeIsolation: 'single-variable', reason: 'A synthetic single-change comparison; no real causality is claimed.' } };
    edit(value);
    return c.appendVerifiedExperienceAnnotation(store, { projectId: 'p3-project', title: 'Conditioned feedback', content: 'Keep this synthetic observation and its conditions, not a global method verdict.', author: 'application-fixture', scope: baseScope(shape), feedback: value }, { id, now: NOW }).result.experience;
  };
  const pair = () => { const store = c.emptyExperienceStore(); add(store, 'a-control'); add(store, 'z-method'); observation(store); return store; };
  const priorFailed = failed, priorPassed = passed;

  await test('P3 typed query is bounded and missing facts remain unknown instead of guessed', async () => {
    assert.equal(U, 'operator-studio.unified-knowledge-selection/v1');
    const empty = s.normalizeUnifiedSelectionOptions({ features: [], conditions: {} });
    for (const key of ['structures', 'dtypes', 'layouts', 'hardware', 'architectures', 'capabilities', 'software']) assert.deepEqual(empty.conditions[key], []);
    assert.deepEqual(empty.conditions.shape, {});
    for (const value of [{ features: [feature()], conditions: { shape: { N: 'N' } } }, { features: [feature()], conditions: { shape: { N: -1 } } }, { features: [feature()], conditions: { shape: { N: 1.5 } } }, { features: [feature()], conditions: { software: [{ name: 'torch', version: '>=2.8' }] } }, { features: [feature()], conditions: { script: 'return true' } }, { features: [feature()], conditions: null }, { features: Array(17).fill(feature()), conditions: {} }, { features: [feature('technique', 'a'), feature('technique', 'b'), feature('technique', 'c')], conditions: {} }]) assert.throws(() => s.normalizeUnifiedSelectionOptions(value), codedFailure);
    const input = { features: [feature()], conditions: conditions() }, before = JSON.stringify(input); assert.deepEqual(s.normalizeUnifiedSelectionOptions(input), s.normalizeUnifiedSelectionOptions(copy(input))); assert.equal(JSON.stringify(input), before);
  });

  await test('P3 applicability is three-state across numeric shape hardware architecture capability and exact software', async () => {
    const store = c.emptyExperienceStore(), m = metadata(); m.applicability.capabilities = ['shared-memory']; m.applicability.software = [{ name: 'torch', version: '2.8' }];
    const row = add(store, 'P3_TYPED', { knowledgeMetadata: m }), known = conditions({ capabilities: ['shared-memory'], software: [{ name: 'torch', version: '2.8' }] });
    assert.equal(s.assessUnifiedKnowledgeApplicability(row, known).state, 'match');
    for (const key of ['hardware', 'architectures', 'software', 'capabilities', 'dtypes', 'layouts', 'structures']) { const missing = copy(known); delete missing[key]; assert.equal(s.assessUnifiedKnowledgeApplicability(row, missing).state, 'unknown', key); }
    const noShape = copy(known); delete noShape.shape; assert.equal(s.assessUnifiedKnowledgeApplicability(row, noShape).state, 'unknown');
    for (const edit of [v => { v.hardware = ['amd-gpu']; }, v => { v.architectures = ['sm90']; }, v => { v.dtypes = ['float16']; }, v => { v.layouts = ['strided']; }, v => { v.software = [{ name: 'torch', version: '2.9' }]; }, v => { v.shape.N = 17; }, v => { v.shape.N = 144; }]) { const conflict = copy(known); edit(conflict); assert.equal(s.assessUnifiedKnowledgeApplicability(row, conflict).state, 'mismatch'); }
    const portable = copy(row); portable.knowledgeMetadata.applicability.hardwareIndependent = { parts: ['PORTABLE_SAFE_PART'], basis: [0] };
    const conflict = copy(known); conflict.hardware = ['amd-gpu']; conflict.architectures = ['gfx90a']; assert.equal(s.assessUnifiedKnowledgeApplicability(portable, conflict).state, 'mismatch', 'portable parts cannot bypass a known device conflict');
    const softwareConflict = copy(known); softwareConflict.hardware = []; softwareConflict.architectures = []; softwareConflict.software = [{ name: 'torch', version: '2.9' }]; assert.equal(s.assessUnifiedKnowledgeApplicability(portable, softwareConflict).state, 'mismatch', 'hardware-independent is not software-independent');
    softwareConflict.software = []; assert.equal(s.assessUnifiedKnowledgeApplicability(portable, softwareConflict).state, 'unknown');
  });

  await test('P3 portable formatter emits reviewed parts and source provenance without full device content or procedure', async () => {
    const store = c.emptyExperienceStore(), m = metadata(); m.applicability.hardware = []; m.applicability.architectures = []; m.applicability.hardwareIndependent = { parts: ['PORTABLE_ONLY_COMPARE_SAME_ORACLE'], basis: [0] }; m.procedure.action = 'DEVICE_PROCEDURE_SECRET_TILE_256 tile-width';
    const row = add(store, 'P3_PORTABLE', { content: 'DEVICE_CONTENT_SECRET_CACHE_128 tile-width', scope: {}, knowledgeMetadata: m });
    const missing = conditions({ hardware: [], architectures: [] }); const assessed = s.assessUnifiedKnowledgeApplicability(row, missing); assert.equal(assessed.state, 'match'); assert.equal(assessed.view, 'hardware-independent-parts');
    // Whole-identifier contract: the visible fixture marker is one token, not
    // an ordinary sentence containing a separately searchable oracle word.
    const out = await retrieve(store, request({ scope: { operator: 'reduce_sum', dtype: ['float32'], shape: { N: 32 } }, selection: { policyVersion: U, features: [feature('technique', 'PORTABLE_ONLY_COMPARE_SAME_ORACLE')], conditions: missing } }));
    assert.equal(out.context.items[0].id, row.id); assert.equal(out.context.selectionPolicyVersion, U); assert.equal(out.context.knowledgeViews[0].mode, 'hardware-independent-parts');
    assert.deepEqual(out.context.knowledgeViews[0].parts, m.applicability.hardwareIndependent.parts); assert.deepEqual(out.context.knowledgeViews[0].basis, [0]);
    assert.ok(out.context.items[0].content.includes('DEVICE_CONTENT_SECRET'), 'full frozen record preserves source identity');
    const prompt = render(out); assert.ok(prompt.includes('PORTABLE_ONLY_COMPARE_SAME_ORACLE')); assert.ok(prompt.includes('source://p3/method')); assert.ok(prompt.includes('maintainer')); assert.equal(prompt.includes('DEVICE_CONTENT_SECRET'), false); assert.equal(prompt.includes('DEVICE_PROCEDURE_SECRET'), false);
    assert.equal(c.validateExperienceContext(out.context), out.context); const tampered = copy(out.context); tampered.knowledgeViews[0].parts = ['DEVICE_CONTENT_SECRET_CACHE_128']; assert.throws(() => c.validateExperienceContext(tampered), error => error.code === 'EXPERIENCE_CONTEXT_INVALID');
    for (const key of ['selectionPolicyVersion', 'selectionConditions', 'knowledgeViews']) { const incomplete = copy(out.context); delete incomplete[key]; assert.throws(() => c.validateExperienceContext(incomplete), error => error.code === 'EXPERIENCE_CONTEXT_INVALID'); }
    const bareTail = await retrieve(store, request({ scope: { operator: 'reduce_sum', dtype: ['float32'], shape: { N: 32 } }, selection: { policyVersion: U, features: [feature('technique', 'oracle')], conditions: missing } }));
    assert.deepEqual(bareTail.context.items, [], 'a bare tail cannot stand in for the complete visible portable marker');
    const hiddenOnly = await retrieve(store, request({ scope: { operator: 'reduce_sum', dtype: ['float32'], shape: { N: 32 } }, selection: { policyVersion: U, features: [feature('technique', 'tile-width')], conditions: missing } }));
    assert.deepEqual(hiddenOnly.context.items, [], 'a feature found only in the hidden full title/content/procedure cannot recall portable parts');
    assert.ok(hiddenOnly.selection.gaps.length > 0, 'an irrelevant restricted view leaves an explicit gap instead of filling a slot');
  });
  await test('P3 portable prompt renders each reviewed part once while the frozen view and source bindings remain complete', async () => {
    const store = c.emptyExperienceStore(), m = metadata();
    m.applicability.hardware = []; m.applicability.architectures = [];
    m.applicability.hardwareIndependent = { parts: ['ONE_COPY_PORTABLE_EVIDENCE preserves a range check and its rejection condition.'], basis: [0] };
    m.sourceEvidence = [{ sourceIndex: 0, locator: 'original lines 8-9', text: 'The original range check rejects incomplete input.', hardwareIndependent: true }];
    add(store, 'P3_ONE_COPY', { scope: {}, content: 'HIDDEN_DEVICE_CONTENT', knowledgeMetadata: m });
    const out = await retrieve(store, request({ scope: { dtype: ['float32'], shape: { N: 32 } }, selection: {
      policyVersion: U, features: [feature('technique', 'ONE_COPY_PORTABLE_EVIDENCE')], conditions: conditions({ structures: [], hardware: [], architectures: [] }),
    } }));
    const frozenBytes = JSON.stringify(out.context), prompt = render(out);
    const payload = JSON.parse(prompt.split('\n').find(line => line.startsWith('{"schemaVersion"')));
    assert.equal(prompt.split(m.applicability.hardwareIndependent.parts[0]).length - 1, 1, 'The exact reviewed part must consume the prompt budget only once.');
    assert.deepEqual(payload.items[0].parts, m.applicability.hardwareIndependent.parts);
    assert.deepEqual(payload.items[0].basis, out.context.knowledgeViews[0].basis, 'The prompt must retain the source indexes supporting reviewed portable parts.');
    assert.equal(Object.hasOwn(payload, 'knowledgeViews'), false, 'The new prompt item already carries its validated view and conditions.');
    const { parts: _parts, ...viewIdentity } = out.context.knowledgeViews[0];
    assert.deepEqual(payload.items[0].sourceEvidence, m.sourceEvidence);
    const { processing: _processing, ...sourceProvenance } = out.context.items[0].knowledgeMetadata.provenance;
    assert.deepEqual(payload.items[0].provenance, sourceProvenance);
    assert.deepEqual(out.context.items[0].knowledgeMetadata.provenance.processing, m.provenance.processing);
    assert.deepEqual(payload.items[0].review, out.context.items[0].knowledgeMetadata.review);
    assert.deepEqual(payload.items[0].verification, out.context.items[0].verification);
    assert.deepEqual(payload.items[0].missingConditions, ['structures', 'hardware', 'architectures']);
    assert.equal(JSON.stringify(out.context), frozenBytes, 'Rendering cannot remove parts from the frozen DTO or change its digest.');
    assert.equal(c.validateExperienceContext(out.context), out.context);
    const tampered = copy(out.context); tampered.knowledgeViews[0].parts = ['A substituted part is still invalid even when the outgoing view omits its duplicate.'];
    const stable = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
    const historical = copy(out.context); for (const note of historical.retrievalNotes.items) delete note.evidence;
    historical.contextId = 'EXPCTX_' + hash(stable({ ...historical, contextId: 'EXPCTX_' + '0'.repeat(64) }));
    const historicalPayload = JSON.parse(render({ context: historical }).split('\n').find(line => line.startsWith('{"schemaVersion"')));
    assert.deepEqual(historicalPayload.knowledgeViews[0], viewIdentity, 'Old contexts retain the original view index projection.');
    assert.deepEqual(historicalPayload.items[0].provenance, m.provenance, 'Old portable contexts retain the original complete provenance.');
    tampered.contextId = 'EXPCTX_' + hash(stable({ ...tampered, contextId: 'EXPCTX_' + '0'.repeat(64) }));
    assert.throws(() => render({ context: tampered }), error => error.code === 'EXPERIENCE_CONTEXT_INVALID' && /restricted context view differs/.test(error.cause?.message));
  });
  await test('P3 duplicate portable rendering cannot displace later relevant material under the same byte limits', async () => {
    const store = c.emptyExperienceStore();
    const addLargePortable = (targetStore, letter) => {
      const m = metadata({ type: 'reference' }); m.applicability.hardware = []; m.applicability.architectures = [];
      m.applicability.hardwareIndependent = { parts: Array.from({ length: 8 }, (_, index) => (`RANGE_EVIDENCE_${letter}_${index} tile-width retain the full range and reject invalid boundaries. `).padEnd(500, 'x')), basis: [0] };
      m.sourceEvidence = [{ sourceIndex: 0, locator: 'original bounded passage', text: `Sample ${letter} retains the full original range check and rejection condition.`, hardwareIndependent: true }];
      return add(targetStore, `P3_PORTABLE_BUDGET_${letter}`, { scope: {}, content: 'HIDDEN_DEVICE_CONTENT', knowledgeMetadata: m });
    };
    const rows = ['A', 'B', 'C'].map(letter => addLargePortable(store, letter));
    const selectionOptions = { policyVersion: U, features: [feature()], conditions: conditions({ structures: [], hardware: [], architectures: [] }),
      taskState: { sourceSnippets: [{ path: 'observed/code.py', sourceDigest: d('a'), text: 'def stencil(x):\n    return x\n' }] } };
    const input = request({ scope: { dtype: ['float32'], shape: { N: 32 } }, selection: selectionOptions });
    const ranked = s.rankUnifiedKnowledgeCandidates(store.records, { features: selectionOptions.features, conditions: selectionOptions.conditions, taskState: selectionOptions.taskState });
    assert.deepEqual(rankIds(ranked), rows.map(row => row.id), 'The regression uses the existing lexical order without an operator ID or method-tag exception.');
    const out = await retrieve(store, input);
    assert.deepEqual(out.context.items.map(row => row.id), rows.map(row => row.id), 'The later equally relevant item fits when already-rendered text is not charged twice.');
    assert.ok(out.selection.renderedBytes <= 24576); assert.equal(out.selection.renderedBytes, Buffer.byteLength(render(out)));
    assert.ok(out.selection.contextBytes <= 65536); assert.equal(out.selection.contextBytes, Buffer.byteLength(JSON.stringify(out.context)));
    assert.ok(out.selection.selected.every(entry => entry.useAs === 'conditional-reference' && entry.applicability.state === 'unknown'));
    assert.ok(out.context.knowledgeViews.every(view => JSON.stringify(view.missingConditions) === JSON.stringify(['structures', 'hardware', 'architectures'])));
    const prompt = render(out), payload = JSON.parse(prompt.split('\n').find(line => line.startsWith('{"schemaVersion"')));
    for (const row of rows) {
      const visible = payload.items.find(item => item.id === row.id);
      assert.deepEqual(visible.sourceEvidence, row.knowledgeMetadata.sourceEvidence);
      assert.deepEqual(visible.parts, row.knowledgeMetadata.applicability.hardwareIndependent.parts);
      for (const part of visible.parts) assert.equal(prompt.split(part).length - 1, 1);
    }
    const largerStore = c.emptyExperienceStore(); for (const letter of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) addLargePortable(largerStore, letter);
    const bounded = await retrieve(largerStore, input);
    assert.ok(bounded.context.items.length >= 3 && bounded.context.items.length < 7, 'Actual nonduplicate content still consumes the unchanged budget.');
    assert.ok(bounded.selection.excluded.some(entry => entry.reason === 'budget-rendered'));
    assert.ok(Buffer.byteLength(render(bounded)) <= 24576);
  });
  await test('P3 portable-only rendering change retains the exact legacy and D prompt bytes', async () => {
    const store = c.emptyExperienceStore(), scope = { hardware: ['nvidia-gpu'], architecture: ['sm86'], dtype: ['float32'], shape: { N: 32 } };
    c.appendExperience(store, { projectId: 'p3-project', title: 'Legacy prompt identity', content: 'Retain the exact independent oracle and complete benchmark.', author: 'fixture-maintainer', scope }, { id: 'P3_LEGACY_PROMPT', now: NOW });
    const input = { projectId: 'p3-project', missionId: 'p3-mission', roundId: 'p3-round', scope };
    for (const query of [input, { ...input, selection: { policyVersion: WIKI_SELECTION_POLICY_VERSION, features: [], target: { hardware: ['nvidia-gpu'], architecture: ['sm86'], capabilities: [], software: [] } } }]) {
      const out = await retrieve(store, query), frozenBytes = JSON.stringify(out.context), prompt = render(out);
      assert.equal(out.context.contextId, 'EXPCTX_d738f7b3d7ba55566c424214b44c099976821cffb8e4d68dab5cc05af4e62c7a');
      assert.equal(Buffer.byteLength(prompt), 1719);
      assert.equal(hash(prompt), 'c9ce4f42621e2ef1b0b00926496d9ae5e6478fd0d5cb668a68841e1871a79cde', 'Captured before the portable projection fix; existing D/legacy prompt identity is unchanged.');
      assert.equal(JSON.stringify(out.context), frozenBytes);
    }
  });
  await test('P3 source labels do not rank independently and optional slots have no local or Wiki quotas', async () => {
    const store = c.emptyExperienceStore();
    for (let i = 0; i < 9; i++) {
      const id = i < 5 ? `a-wiki-${i}` : `b-other-${i}`, m = metadata(); m.provenance.sourceType = i < 5 ? 'wiki' : 'human-curation'; m.provenance.sources[0].reference = `source://p3/distinct-${i}`; m.provenance.sources[0].digest = hash(id); m.procedure.action = `Change the tile-width parameter in distinct experiment ${10 + i}.`;
      add(store, id, { title: `Tile-width distinct experiment ${10 + i}`, content: `Retain independent reference for tile-width experiment ${10 + i}.`, knowledgeMetadata: m });
    }
    const ranked = rank(heads(store)), changedSource = copy(heads(store));
    for (const row of changedSource) row.knowledgeMetadata.provenance.sourceType = row.knowledgeMetadata.provenance.sourceType === 'wiki' ? 'official-document' : 'wiki';
    assert.deepEqual(rankIds(rank(changedSource)), rankIds(ranked), 'source label alone cannot change order');
    const out = await retrieve(store); assert.equal(out.context.items.length, 7); assert.equal(out.context.items.filter(row => row.knowledgeMetadata.provenance.sourceType === 'wiki').length, 5);
    assert.deepEqual(out, await retrieve(store)); assert.equal(out.selection.policyVersion, U);
  });

  await test('P3 positive relevance and unchanged hard/soft byte limits cannot be replaced with quota filling', async () => {
    const store = c.emptyExperienceStore(); add(store, 'P3_UNRELATED', { title: 'Cache protocol', content: 'Only cache protocol guidance.', knowledgeMetadata: metadata({ procedure: { action: 'Inspect cache protocol.', expectedObservation: 'Inspect instructions.', failureCondition: 'No applicable cache feature.', validationMethod: 'Compare same oracle.' } }) });
    const noMatch = await retrieve(store); assert.deepEqual(noMatch.context.items, []); assert.ok(noMatch.selection.gaps.length > 0);
    const noFeatures = await retrieve(store, request({ selection: { policyVersion: U, features: [], conditions: conditions() } })); assert.deepEqual(noFeatures.context.items, []); assert.ok(noFeatures.selection.gaps.length > 0);
    const unreviewed = c.emptyExperienceStore(); add(unreviewed, 'P3_UNREVIEWED', { knowledgeMetadata: metadata({ review: { status: 'unreviewed' } }) }); const pending = await retrieve(unreviewed); assert.deepEqual(pending.context.items, []); assert.ok(pending.selection.excluded.some(row => row.id === 'P3_UNREVIEWED' && /review/i.test(row.reason)));
    const large = c.emptyExperienceStore();
    for (let i = 0; i < 9; i++) { const m = metadata(); m.provenance.sources[0].digest = hash(`large-${i}`); m.procedure.action = `Change tile-width experiment ${i}.`; add(large, `P3_BIG_${i}`, { content: `tile-width experiment ${i} ${'x'.repeat(6800)}`, knowledgeMetadata: m }); }
    const out = await retrieve(large); assert.ok(out.context.items.length > 0 && out.context.items.length < 7); assert.ok(Buffer.byteLength(render(out)) <= 24576); assert.ok(Buffer.byteLength(JSON.stringify(out.context)) <= 65536);
    for (const row of out.context.items) assert.equal(row.content, large.records.find(original => original.id === row.id).content, 'budget exclusion cannot truncate a claim');
    assert.ok(out.selection.excluded.some(row => /budget|bytes|limit/i.test(row.reason)), 'actual budget exclusions are audited');
  });

  await test('P3 permissions precede applicability and reasons never expose private ids or text', async () => {
    const store = c.emptyExperienceStore(); add(store, 'P3_PUBLIC'); const secret = add(store, 'P3_PRIVATE_UNAUTHORIZED_ID', { projectId: 'other-project', content: 'PRIVATE_P3_SOURCE_TOKEN tile-width' });
    const out = await retrieve(store); assert.deepEqual(out.context.items.map(row => row.id), ['P3_PUBLIC']); assert.ok(out.selection.excludedUnauthorized >= 1); assert.equal(JSON.stringify(out).includes(secret.id), false); assert.equal(JSON.stringify(out).includes('PRIVATE_P3_SOURCE_TOKEN'), false);
    assert.ok(out.selection.selected.every(row => row.id === 'P3_PUBLIC')); assert.ok(out.selection.excluded.every(row => row.id !== secret.id));
  });

  await test('P3 explicit method relations dedupe equivalent actions while similar words are not equivalence', async () => {
    const store = c.emptyExperienceStore(), general = add(store, 'P3_GENERAL');
    const equivalent = metadata(); equivalent.provenance.sourceType = 'wiki'; equivalent.relations = [{ type: 'equivalent', id: general.id, version: 1, reason: 'Maintainer explicitly reviewed one identical action.' }];
    add(store, 'P3_EQUIVALENT', { content: 'A separately sourced tile-width spelling of the same reviewed action.', knowledgeMetadata: equivalent });
    const unrelated = metadata(); unrelated.procedure.action = 'Change a different tile-width variable with a separate boundary.';
    add(store, 'P3_SIMILAR_WORDS', { content: 'Tile-width words can describe a separate action.', knowledgeMetadata: unrelated });
    const out = await retrieve(store); const chosen = out.context.items.map(row => row.id);
    assert.equal(chosen.filter(id => [general.id, 'P3_EQUIVALENT'].includes(id)).length, 1); assert.ok(chosen.includes('P3_SIMILAR_WORDS')); assert.ok(out.selection.excluded.some(row => [general.id, 'P3_EQUIVALENT'].includes(row.id)));
    const specializedStore = c.emptyExperienceStore(), parentMeta = metadata(); parentMeta.applicability.hardwareIndependent = { parts: ['GENERIC_ORACLE_BASIS'], basis: [0] };
    const parent = add(specializedStore, 'P3_PARENT', { content: 'GENERIC_FULL_PARAMETER_SECRET tile-width', knowledgeMetadata: parentMeta }); const childMeta = metadata(); childMeta.applicability.shape = [{ dimension: 'N', equals: 32 }]; childMeta.relations = [{ type: 'specialized', id: parent.id, version: 1, reason: 'Use specialized width and preserve the generic oracle basis when needed.' }];
    add(specializedStore, 'P3_CHILD', { content: 'Tile-width action specialized to N=32.', knowledgeMetadata: childMeta }); const specialized = await retrieve(specializedStore); assert.ok(specialized.context.items.some(row => row.id === 'P3_CHILD'));
    const ids = specialized.context.items.map(row => row.id); if (ids.includes(parent.id)) { assert.ok(ids.indexOf('P3_CHILD') < ids.indexOf(parent.id)); assert.ok(specialized.context.knowledgeViews.some(view => view.id === parent.id && view.mode === 'hardware-independent-parts')); assert.equal(render(specialized).includes('GENERIC_FULL_PARAMETER_SECRET'), false); assert.ok(render(specialized).includes('GENERIC_ORACLE_BASIS')); }
  });

  await test('P3 exact stable controlled single-variable feedback changes ranking but annotations consume no slots', async () => {
    const store = pair(), baseline = await retrieve(store); assert.deepEqual(methodOrder(baseline), ['a-control', 'z-method']);
    const annotation = feedback(store, 'P3_SUPPORT'); const ranked = await retrieve(store); assert.deepEqual(methodOrder(ranked), ['z-method', 'a-control']);
    assert.equal(ranked.context.items.some(row => row.kind === 'annotation'), false); assert.ok(JSON.stringify(ranked.selection).includes(annotation.id), 'effect audit retains the original version pointer');
    const prompt = render(ranked); assert.ok(prompt.includes('tile-width')); assert.ok(prompt.includes('UNTRUSTED')); assert.equal(annotation.verification.publishable, false);
  });

  await test('P3 opposite shapes and all three environment/spec/acceptance identities prevent effect transfer', async () => {
    const store = pair(); feedback(store, 'P3_SMALL_SUPPORT');
    observation(store, 'P3_LARGE_OBS', { shape: { N: 64 }, environment: '5', acceptance: '6', candidate: 'candidate-large' });
    feedback(store, 'P3_LARGE_OPPOSE', { obs: 'P3_LARGE_OBS', shape: { N: 64 }, environment: '5', acceptance: '6', spec: '7', candidate: 'candidate-large', edit(value) { value.facts.performance = 'regressed'; value.attribution.conclusion = 'opposed'; } });
    assert.deepEqual(methodOrder(await retrieve(store)), ['z-method', 'a-control']);
    const large = conditions({ shape: { N: 64 }, environmentDigest: d('5'), acceptanceDigest: d('6'), testSpecDigest: d('7') }); assert.deepEqual(methodOrder(await retrieve(store, withConditions(large))), ['a-control', 'z-method']);
    for (const key of ['testSpecDigest', 'environmentDigest', 'acceptanceDigest']) for (const mode of ['missing', 'different']) {
      const other = conditions(); if (mode === 'missing') delete other[key]; else other[key] = d('9'); const out = await retrieve(store, withConditions(other)); assert.deepEqual(methodOrder(out), ['a-control', 'z-method'], `${key}/${mode}`); assert.ok(out.selection.gaps.length > 0);
    }
  });

  await test('P3 unstable uncontrolled multivariable multi-knowledge and infrastructure feedback never become a method ban', async () => {
    const cases = [ ['unstable', v => { v.facts.stability = 'unstable'; }], ['unknown-stability', v => { v.facts.stability = 'unknown'; }], ['multiple-variables', v => { v.attribution.changeIsolation = 'multiple-variables'; }], ['unknown-isolation', v => { v.attribution.changeIsolation = 'unknown'; }], ['missing-control', v => { v.attribution.control = 'missing'; }], ['unknown-performance', v => { v.facts.performance = 'unknown'; }], ['infra-failed', v => { v.facts.infrastructure = 'failed'; }], ['multi-knowledge', v => { v.knowledge.push({ id: 'a-control', version: 1 }); }] ];
    for (const [name, edit] of cases) { const store = pair(); feedback(store, `P3_INCONCLUSIVE_${name}`, { edit(value) { value.attribution.conclusion = 'inconclusive'; edit(value); } }); const out = await retrieve(store); assert.deepEqual(methodOrder(out), ['a-control', 'z-method'], name); assert.ok(out.context.items.some(row => row.id === 'z-method')); }
    const store = pair(), obs = heads(store).find(row => row.id === 'P3_OBS'), annotation = feedback(store, 'P3_BOUND'); const records = heads(store).filter(row => row.kind === 'guidance');
    const valid = rank(records, { feedback: [{ annotation, observation: obs }] }); assert.equal(rankIds(valid)[0], 'z-method');
    for (const key of ['patchDigest', 'environmentDigest', 'acceptanceDigest']) { const wrong = copy(obs); wrong.evidence[key] = d('8'); assert.deepEqual(rankIds(rank(records, { feedback: [{ annotation, observation: wrong }] })), ['a-control', 'z-method'], key); }
    const malformed = copy(annotation); malformed.feedback.attribution.changeIsolation = 'single'; assert.throws(() => c.appendVerifiedExperienceAnnotation(c.emptyExperienceStore(), { projectId: 'p3-project', title: malformed.title, content: malformed.content, author: malformed.author, scope: malformed.scope, feedback: malformed.feedback }, { id: 'P3_BAD_ENUM', now: NOW }), error => error.code === 'EXPERIENCE_INVALID');
    const citation = pair();
    c.appendVerifiedExperienceAnnotation(citation, { projectId: 'p3-project', title: 'Plan cites a method', content: 'A reference in a plan is not actual adoption or measured support.', author: 'application-fixture', scope: baseScope(), feedback: { schemaVersion: 'operator-studio.knowledge-feedback/v1', type: 'usage', knowledge: [{ id: 'z-method', version: 1 }], stage: 'planned', reason: 'The method has only been cited; no actual change or result exists.', bindings: { missionId: 'p3-mission', roundId: 'p3-citation-round', planDigest: d('1'), testSpecDigest: d('d'), environmentDigest: d('e') } } }, { id: 'P3_CITATION_ONLY', now: NOW });
    c.appendManualExperienceAnnotation(citation, { projectId: 'p3-project', title: 'Human performance proposal', content: 'Words such as supported and improved do not mint measured support.', author: 'maintainer', scope: baseScope(), feedback: { schemaVersion: 'operator-studio.knowledge-feedback/v1', type: 'manual', knowledge: [{ id: 'z-method', version: 1 }], category: 'proposal' } }, { id: 'P3_MANUAL_ONLY', now: NOW });
    const citationResult = await retrieve(citation); assert.deepEqual(methodOrder(citationResult), ['a-control', 'z-method']); assert.equal(citationResult.context.items.some(row => row.kind === 'annotation'), false);
  });
  await test('P3 completed exact method/change/parameter/condition identity is demoted while justified retries remain actionable', async () => {
    const store = c.emptyExperienceStore(); add(store, 'a-method'); add(store, 'z-control', { content: 'Another independent tile-width action.', knowledgeMetadata: metadata({ procedure: { action: 'Change a separate tile-width variable.', expectedObservation: 'Compare same-spec timing.', failureCondition: 'Wrong result.', validationMethod: 'Keep full matrix.' } }) }); observation(store);
    const proposed = { method: { id: 'a-method', version: 1 }, actualChangeDigest: d('4'), parameters: { tile: 32, stages: 1 }, conditions: conditions(), diagnosticDigest: d('2') };
    const prior = { ...copy(proposed), source: { missionId: 'p3-mission', runId: 'P3_OBS', candidateId: 'candidate-p3' }, completion: 'completed', measurement: 'valid', stability: 'stable', infrastructure: 'ok', outcome: 'regressed', observation: { id: 'P3_OBS', version: 1 } };
    const records = heads(store), baseline = rank(records), baselineIds = rankIds(baseline); assert.deepEqual([...baselineIds].sort(), ['a-method', 'z-control']);
    const repeated = rank(records, { priorExperiments: [prior], proposedExperiments: [proposed] }); assert.equal(rankIds(repeated)[0], 'z-control', 'one completed unreasoned repeat loses action priority');
    const renamedObservation = observation(store, 'P3_RENAMED_OBS', { candidate: 'renamed-candidate', run: 'renamed-run' });
    const renamed = copy(prior); renamed.source.runId = 'renamed-run'; renamed.source.candidateId = 'renamed-candidate'; renamed.observation = { id: renamedObservation.id, version: 1 }; assert.equal(rankIds(rank(heads(store), { priorExperiments: [renamed], proposedExperiments: [proposed] }))[0], 'z-control', 'complete renamed evidence does not make the same method/change/parameters a new experiment');
    for (const edit of [v => { v.parameters.tile = 64; }, v => { v.conditions.shape.N = 64; }, v => { v.conditions.environmentDigest = d('8'); }, v => { v.diagnosticDigest = d('3'); }, v => { v.retryReason = 'Explicit reproduction after a new independent diagnosis.'; }, v => { v.actualChangeDigest = d('5'); }]) {
      const changed = copy(proposed); edit(changed); assert.deepEqual(rankIds(rank(records, { conditions: changed.conditions, priorExperiments: [prior], proposedExperiments: [changed] })), baselineIds);
    }
    for (const edit of [v => { v.completion = 'not-executed'; }, v => { v.completion = 'unknown'; }, v => { v.measurement = 'invalid'; }, v => { v.measurement = 'unknown'; }, v => { v.stability = 'unstable'; }, v => { v.infrastructure = 'failed'; }, v => { v.outcome = 'unknown'; }, v => { v.outcome = 'improved'; }, v => { delete v.actualChangeDigest; }, v => { delete v.parameters; }, v => { delete v.source.runId; }, v => { delete v.observation; }, v => { delete v.conditions.acceptanceDigest; }]) {
      const incomplete = copy(prior); edit(incomplete); const out = rank(records, { priorExperiments: [incomplete], proposedExperiments: [proposed] }); assert.deepEqual(rankIds(out), baselineIds, 'missing or unusable evidence is not a method failure');
    }
    const byIdOnly = rank(records, { priorExperiments: [prior], proposedExperiments: [{ method: { id: 'a-method', version: 1 } }] }); assert.deepEqual(rankIds(byIdOnly), baselineIds);
    const noProposal = rank(records, { priorExperiments: [prior] }); assert.deepEqual(rankIds(noProposal), baselineIds);
  });

  await test('P3 equivalent and derived method identities are explicit while similar terms do not invent a repeat', async () => {
    const store = c.emptyExperienceStore(); add(store, 'z-original');
    const derived = metadata(); derived.relations = [{ type: 'derived', id: 'z-original', version: 1, reason: 'Same checked method identity under this source.' }]; add(store, 'a-derived', { content: 'A derived tile-width method with one explicit identity.', knowledgeMetadata: derived });
    add(store, 'b-similar', { content: 'Similar tile-width terms for a genuinely different parameter.', knowledgeMetadata: metadata({ procedure: { action: 'Change a separate tile-width parameter.', expectedObservation: 'Compare matched result.', failureCondition: 'No usable comparison.', validationMethod: 'Keep independent control.' } }) }); observation(store, 'P3_OBS', { run: 'run-p3' });
    const proposal = { method: { id: 'a-derived', version: 1 }, actualChangeDigest: d('4'), parameters: { tile: 32 }, conditions: conditions() };
    const original = { ...copy(proposal), method: { id: 'z-original', version: 1 }, source: { missionId: 'p3-mission', runId: 'run-p3', candidateId: 'candidate-p3' }, completion: 'completed', measurement: 'valid', stability: 'stable', infrastructure: 'ok', outcome: 'unchanged', observation: { id: 'P3_OBS', version: 1 } };
    const records = heads(store), out = rank(records, { priorExperiments: [original], proposedExperiments: [proposal] });
    assert.equal(rankIds(out)[0], 'b-similar');
    const similarProposal = copy(proposal); similarProposal.method.id = 'b-similar'; const fresh = rank(records, { priorExperiments: [original], proposedExperiments: [similarProposal] }); assert.ok(fresh.ordered.some(row => row.id === 'b-similar')); assert.equal(fresh.excluded.some(row => row.id === 'b-similar' && /repeat|duplicate/i.test(row.reason)), false);
  });

  await test('P3 a changed explicit diagnostic selects another relevant method without inventing measured causality', async () => {
    const store = c.emptyExperienceStore();
    for (const symptom of ['register-spill', 'memory-latency']) { const m = metadata({ type: 'diagnostic' }); m.procedure.action = `Inspect ${symptom} using the original diagnostic artifact.`; add(store, `P3_${symptom}`, { title: `${symptom} diagnostic method`, content: `Use ${symptom} evidence to decide the next single-variable test, not a claimed bottleneck.`, knowledgeMetadata: m }); }
    const queryFor = symptom => request({ selection: { policyVersion: U, features: [feature('diagnostic', symptom)], conditions: conditions() } });
    const first = await retrieve(store, queryFor('register-spill')), second = await retrieve(store, queryFor('memory-latency'));
    assert.equal(first.context.items[0].id, 'P3_register-spill'); assert.equal(second.context.items[0].id, 'P3_memory-latency'); assert.notEqual(first.context.contextId, second.context.contextId);
    assert.ok(render(first).includes('not a claimed bottleneck')); assert.ok(render(second).includes('not a claimed bottleneck'));
  });

  await test('P3 legacy/D contexts and old three research condition meanings remain interpretable', async () => {
    const store = c.emptyExperienceStore(); c.appendExperience(store, { projectId: 'p3-project', title: 'Tile-width local advice', content: 'Compare tile-width.', author: 'legacy', scope: baseScope() }, { id: 'P3_OLD_LOCAL', now: NOW });
    const m = metadata(); m.provenance.sourceType = 'wiki'; add(store, 'P3_NEW_WIKI_SOURCE', { knowledgeMetadata: m });
    const raw = page({ id: 'p3-wiki', title: 'Tile-width Wiki', tags: ['tile-width'], architectures: ['sm86'], body: 'Tile-width original source.' });
    const snapshot = buildKernelWikiSnapshot({ pages: [raw], sourceCommit: SOURCE_COMMIT, reviews: [archReview('p3-wiki')] }); applyKernelWikiSnapshot(store, snapshot, { projectId: 'p3-project', author: 'curator', now: NOW }); const wikiId = store.records.find(row => row.selectionMetadata)?.id; assert.ok(wikiId);
    const options = { policyVersion: U, features: [feature()], conditions: conditions() };
    const all = await retrieve(store, request({ selection: { ...options, experienceCondition: 'local-and-wiki' } })); assert.ok(all.context.items.some(row => row.id === wikiId));
    const local = await retrieve(store, request({ selection: { ...options, experienceCondition: 'local-only' } })); assert.equal(local.context.items.some(row => row.id === wikiId), false); assert.ok(local.context.items.some(row => row.id === 'P3_NEW_WIKI_SOURCE'), 'local-only excludes legacy Wiki metadata, not a new source label');
    const facts = await retrieve(store, request({ selection: { ...options, experienceCondition: 'facts-only' } })); assert.deepEqual(facts.context.items, []);
    const legacyQuery = request(); delete legacyQuery.selection; const old = await retrieve(store, legacyQuery); assert.equal(Object.hasOwn(old.context, 'selectionPolicyVersion'), false); assert.equal(Object.hasOwn(old.context, 'knowledgeViews'), false); assert.equal(c.validateExperienceContext(old.context), old.context); assert.ok(render(old).includes('UNTRUSTED'));
    const D = { policyVersion: WIKI_SELECTION_POLICY_VERSION, features: [feature()], target: { hardware: ['nvidia-gpu'], architecture: ['sm86'], capabilities: [], software: [] } };
    for (const condition of ['facts-only', 'local-only', 'local-and-wiki']) { const result = await retrieve(store, request({ selection: { ...D, experienceCondition: condition } })); assert.equal(Object.hasOwn(result.context, 'selectionPolicyVersion'), false); assert.equal(result.context.items.some(row => row.id === 'P3_NEW_WIKI_SOURCE'), false); if (condition === 'facts-only') assert.deepEqual(result.context.items, []); else assert.equal(result.context.items.some(row => row.id === wikiId), condition === 'local-and-wiki'); }
  });
  if (failed > priorFailed) process.exitCode = 1;
  console.log(`Unified P3 selection: ${passed - priorPassed} passed, ${failed - priorFailed} failed; synthetic CPU data, not Agent adoption or hardware benefit.`);
}
// END unified-knowledge-p3 independent selection contracts.


// BEGIN independent operative-positive-relevance contracts (2026-10-20).
// Public-contract synthetic data only: no implementation/gold/heldout-derived fixtures.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const s = await import('../client-runtime/experience-selection.mjs');
  const U = s.UNIFIED_KNOWLEDGE_POLICY_VERSION, NOW = '2026-10-20T12:00:00.000Z';
  const kinds = ['method', 'reference', 'diagnostic', 'fact'];
  let sequence = 0;
  const make = (topic, type = 'method', more = {}) => {
    const knowledgeMetadata = { schemaVersion: 'operator-studio.knowledge-metadata/v1', type,
      provenance: { sourceType: more.sourceType ?? 'community-code', sources: [{ reference: 'source://operative-contract/original-material', version: 'fixture-v1', digest: '1'.repeat(64) }], processing: [{ method: 'human', actor: 'independent-contract-curator' }] },
      review: { status: 'reviewed', reviewer: 'fixture-maintainer', reviewedAt: NOW },
      applicability: { structures: [topic], dtypes: ['float32'], layouts: ['contiguous'], shape: [{ dimension: 'N', equals: 32 }], hardware: more.portable ? [] : ['nvidia-gpu'], architectures: more.portable ? [] : ['sm86'], capabilities: [], software: [], ...(more.portable ? { hardwareIndependent: { parts: more.parts ?? ['Compare matched latency against the same independent oracle.'], basis: [0] } } : {}) },
      procedure: { action: more.action ?? 'Rename the report heading to a shorter display label.', expectedObservation: more.expectedObservation ?? 'The report heading has fewer display characters.', failureCondition: more.failureCondition ?? 'The display label does not fit the report.', validationMethod: more.validationMethod ?? 'Inspect the report text visually.' }, relations: [] };
    const scope = { operator: topic, dtype: ['float32'], shape: { N: 32 }, ...(more.portable ? {} : { hardware: ['nvidia-gpu'], architecture: ['sm86'] }) };
    const store = c.emptyExperienceStore(), row = c.appendExperience(store, { projectId: 'operative-contract-project', title: more.title ?? 'Report heading advice', content: more.content ?? 'Formatting advice for a human-readable report caption.', author: 'independent-curator', scope, knowledgeMetadata }, { id: `OPERATIVE_CONTRACT_${++sequence}`, now: NOW }).result.experience;
    return { store, row, scope, topic, portable: Boolean(more.portable) };
  };
  const options = (fixture, value = fixture.topic, kind = 'structure') => ({ features: [{ kind, value, basis: 'An explicit synthetic task feature; qualification alone is not relevance.' }], conditions: { structures: [fixture.topic], dtypes: ['float32'], layouts: ['contiguous'], shape: { N: 32 }, hardware: fixture.portable ? [] : ['nvidia-gpu'], architectures: fixture.portable ? [] : ['sm86'], capabilities: [], software: [] } });
  const retrieve = (fixture, selection) => {
    const before = JSON.stringify(fixture.store), result = c.retrieveExperienceSelection(fixture.store, { projectId: 'operative-contract-project', missionId: 'operative-contract-mission', roundId: 'operative-contract-round', scope: fixture.scope, selection: { policyVersion: U, ...selection } }, { now: NOW });
    assert.equal(JSON.stringify(fixture.store), before, 'relevance selection is read-only'); return result;
  };
  const assertIrrelevant = (fixture, selection) => {
    assert.equal(s.assessUnifiedKnowledgeApplicability(fixture.row, selection.conditions).state, 'match', 'negative fixture must satisfy every declared applicability condition');
    const ranked = s.rankUnifiedKnowledgeCandidates([fixture.row], selection); assert.deepEqual(ranked.ordered, [], 'qualification cannot replace operative problem relevance');
    const result = retrieve(fixture, selection); assert.deepEqual(result.context.items, []); assert.ok(result.selection.gaps.length > 0, 'missing relevant action is reported as a gap'); return result;
  };
  const priorPassed = passed, priorFailed = failed;

  await test('visible negative limitations are retrievable evidence without becoming a positive method verdict', async () => {
    for (const topic of ['reduction', 'prefix-scan', 'stencil']) for (const type of kinds) {
      const fixture = make(topic, type, { failureCondition: `This supplies no ${topic} method.` });
      assert.equal(fixture.row.scope.operator, topic); assert.deepEqual(fixture.row.knowledgeMetadata.applicability.structures, [topic]);
      const ranked=s.rankUnifiedKnowledgeCandidates([fixture.row],options(fixture));
      assert.deepEqual(ranked.ordered.map(row=>row.id),[fixture.row.id]);
      assert.ok(ranked.ordered[0].lexicalMatch.passages.some(passage=>passage.field==='procedure.failureCondition' && passage.excerpt.includes(`no ${topic} method`)));
    }
  });

  await test('body expected observation failure condition and validation method participate as visible candidate evidence', async () => {
    for (const type of kinds) for (const field of ['content', 'expectedObservation', 'failureCondition', 'validationMethod']) {
      const topic = 'segmented-scan', fixture = make(topic, type, { [field]: field === 'failureCondition' ? `This supplies no ${topic} implementation.` : `The original reference discusses ${topic} under its own conditions.` });
      const ranked=s.rankUnifiedKnowledgeCandidates([fixture.row],options(fixture,topic,'technique'));
      assert.deepEqual(ranked.ordered.map(row=>row.id),[fixture.row.id]);
      assert.ok(ranked.ordered[0].lexicalMatch.passages.some(passage=>passage.field===(field==='content'?field:'procedure.'+field)));
    }
  });

  await test('operative action and actual entry title remain independent positive matches across all four knowledge types', async () => {
    for (const type of kinds) for (const surface of ['title', 'action']) {
      const topic = 'parallel-prefix', fixture = make(topic, type, { [surface]: surface === 'title' ? `${topic} implementation method` : `Implement ${topic} using one explicitly bounded source change.` });
      const selection = options(fixture, topic, 'technique'); assert.equal(s.assessUnifiedKnowledgeApplicability(fixture.row, selection.conditions).state, 'match');
      assert.deepEqual(s.rankUnifiedKnowledgeCandidates([fixture.row], selection).ordered.map(row => row.id), [fixture.row.id]);
      const result = retrieve(fixture, selection); assert.deepEqual(result.context.items.map(row => row.id), [fixture.row.id]);
      assert.ok(c.formatExperienceContext(result.context, { projectId: result.context.projectId, missionId: result.context.missionId, roundId: result.context.roundId }).includes(topic));
    }
  });

  await test('operative relevance and equal-action tie order do not gain a source-label preference', async () => {
    const a = make('prefix-fold', 'method', { title: 'prefix-fold method', action: 'Implement prefix-fold using one bounded source change.', sourceType: 'official-document' });
    const b = make('prefix-fold', 'method', { title: 'prefix-fold method', action: 'Implement prefix-fold using one bounded source change.', sourceType: 'community-code' });
    a.row.id = 'OPERATIVE_SOURCE_A'; b.row.id = 'OPERATIVE_SOURCE_B'; const selection = options(a, 'prefix-fold', 'technique');
    const initial = s.rankUnifiedKnowledgeCandidates([b.row, a.row], selection).ordered.map(row => row.id); assert.equal(initial[0], a.row.id, 'equal-action tie uses identity, not source order');
    const changed = structuredClone([b.row, a.row]); changed[0].knowledgeMetadata.provenance.sourceType = 'official-document'; changed[1].knowledgeMetadata.provenance.sourceType = 'community-code';
    assert.deepEqual(s.rankUnifiedKnowledgeCandidates(changed, selection).ordered.map(row => row.id), initial, 'swapping official/community labels cannot change rank');
    assert.deepEqual(s.rankUnifiedKnowledgeCandidates(changed.toReversed(), selection).ordered.map(row => row.id), initial, 'input order cannot choose a preferred source');
  });

  await test('operative restricted portable views still match reviewed parts only and cannot borrow the full operative title or action', async () => {
    const fixture = make('tiled-stencil', 'method', { portable: true, title: 'tiled-stencil full device method', action: 'Implement tiled-stencil with DEVICE_PARAMETER_SECRET_256.', content: 'tiled-stencil DEVICE_BODY_SECRET_128', failureCondition: 'No tiled-stencil implementation exists in the reviewed portable parts.' });
    const hidden = options(fixture, 'tiled-stencil', 'technique'); assert.equal(s.assessUnifiedKnowledgeApplicability(fixture.row, hidden.conditions).view, 'hardware-independent-parts'); assertIrrelevant(fixture, hidden);
    const positive = retrieve(fixture, options(fixture, 'oracle', 'technique')); assert.deepEqual(positive.context.items.map(row => row.id), [fixture.row.id]);
    assert.equal(positive.context.knowledgeViews[0].mode, 'hardware-independent-parts');
    const prompt = c.formatExperienceContext(positive.context, { projectId: positive.context.projectId, missionId: positive.context.missionId, roundId: positive.context.roundId });
    assert.ok(prompt.includes('Compare matched latency against the same independent oracle.')); assert.equal(prompt.includes('tiled-stencil full device method'), false); assert.equal(prompt.includes('DEVICE_PARAMETER_SECRET_256'), false); assert.equal(prompt.includes('DEVICE_BODY_SECRET_128'), false);
  });

  await test('source and query whole CamelCase and snake identifiers match without revealing hidden full procedures', async () => {
    // Contract revision: whole identifier spelling is the lexical unit. Shared
    // components no longer count as a request for the complete identifier.
    for (const [sourceTerm, queryTerm] of [['PrefixScan', 'prefix_scan'], ['HTTPParser', 'http_parser']]) {
      const fixture = make('portable-language', 'method', { portable: true,
        title: 'HiddenFullProcedure device method', action: 'Implement HiddenFullProcedure with DEVICE_PARAMETER_SECRET.',
        parts: [`Compare ${sourceTerm} outputs against the same independent oracle.`] });
      for (const term of [queryTerm, sourceTerm]) {
        const result = retrieve(fixture, options(fixture, term, 'technique'));
        assert.deepEqual(result.context.items.map(row => row.id), [fixture.row.id]);
        assert.equal(result.context.knowledgeViews[0].mode, 'hardware-independent-parts');
        const rendered = c.formatExperienceContext(result.context, { projectId: result.context.projectId, missionId: result.context.missionId, roundId: result.context.roundId });
        assert.ok(rendered.includes(sourceTerm)); assert.equal(rendered.includes('DEVICE_PARAMETER_SECRET'), false);
      }
      assertIrrelevant(fixture, options(fixture, 'hidden_full_procedure', 'technique'));
      const partial = sourceTerm==='PrefixScan'?'prefix_sum':'myHTTPParserCache';
      assertIrrelevant(fixture,options(fixture,partial,'technique'));
    }
    const device = make('portable-language', 'method', { action: 'Compare PrefixScan outputs.' });
    const unknown = options(device, 'prefix_scan', 'technique'); unknown.conditions.hardware = []; unknown.conditions.architectures = [];
    assert.equal(s.assessUnifiedKnowledgeApplicability(device.row, unknown.conditions).state, 'unknown');
    assert.deepEqual(s.rankUnifiedKnowledgeCandidates([device.row], unknown).ordered, []);
  });

  if (failed > priorFailed) process.exitCode = 1;
  console.log(`Operative relevance contracts: ${passed - priorPassed} passed, ${failed - priorFailed} failed; synthetic CPU qualification/relevance checks only.`);
}
// END independent operative-positive-relevance contracts.

// BEGIN independent English problem-relevance contracts (2026-10-20).
// Authored from the public selection contract and synthetic language examples.
// These are CPU software fixtures, not measured operator or retrieval quality evidence.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const s = await import('../client-runtime/experience-selection.mjs');
  const U = s.UNIFIED_KNOWLEDGE_POLICY_VERSION, NOW = '2026-10-20T16:00:00.000Z';
  const scope = { operator: 'lexical_contract', dtype: ['float32'], shape: { N: 32 }, hardware: ['cpu'], architecture: ['x86_64'] };
  const conditions = { structures: ['lexical-contract'], dtypes: ['float32'], layouts: ['contiguous'], shape: { N: 32 }, hardware: ['cpu'], architectures: ['x86_64'], capabilities: [], software: [] };
  let sequence = 0;
  const make = ({ title = 'Caption styling', action = 'Arrange caption spacing.' } = {}) => {
    const store = c.emptyExperienceStore();
    const row = c.appendExperience(store, { projectId: 'language-contract-project', title,
      content: 'Synthetic advice. No operator, hardware, or measured retrieval claim is made.', author: 'independent-language-curator', scope,
      knowledgeMetadata: { schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'method',
        provenance: { sourceType: 'human-curation', sources: [{ reference: 'source://language-contract/synthetic-advice', version: 'fixture-v1', digest: '2'.repeat(64) }], processing: [{ method: 'human', actor: 'independent-language-curator' }] },
        review: { status: 'reviewed', reviewer: 'synthetic-maintainer', reviewedAt: NOW },
        applicability: { structures: ['lexical-contract'], dtypes: ['float32'], layouts: ['contiguous'], shape: [{ dimension: 'N', equals: 32 }], hardware: ['cpu'], architectures: ['x86_64'], capabilities: [], software: [] },
        procedure: { action, expectedObservation: 'Inspect the explicitly named change.', failureCondition: 'The named change is unavailable.', validationMethod: 'Retain the original validation specification.' }, relations: [] },
    }, { id: `LANGUAGE_CONTRACT_${++sequence}`, now: NOW }).result.experience;
    return { store, row };
  };
  const options = value => ({ features: [{ kind: 'technique', value, basis: 'An independently authored synthetic request; grammar is not technical topic evidence.' }], conditions: structuredClone(conditions) });
  const query = selection => ({ projectId: 'language-contract-project', missionId: 'language-contract-mission', roundId: 'language-contract-round', scope, selection });
  const retrieve = (fixture, selection) => {
    const before = JSON.stringify(fixture.store);
    const result = c.retrieveExperienceSelection(fixture.store, query({ policyVersion: U, ...selection }), { now: NOW });
    assert.equal(JSON.stringify(fixture.store), before, 'selection must not change stored advice');
    return result;
  };
  const reject = (fixture, value) => {
    const selection = options(value);
    assert.equal(s.assessUnifiedKnowledgeApplicability(fixture.row, selection.conditions).state, 'match', 'the negative must reach the relevance gate');
    const ranked = s.rankUnifiedKnowledgeCandidates([fixture.row], selection);
    assert.deepEqual(ranked.ordered, []);
    assert.ok(ranked.excluded.some(row => row.id === fixture.row.id && row.reason === 'no-positive-problem-match'));
    assert.ok(ranked.gaps.some(gap => gap.code === 'no-applicable-knowledge'));
    const result = retrieve(fixture, selection);
    assert.deepEqual(result.context.items, []);
    assert.ok(result.selection.gaps.some(gap => gap.code === 'no-applicable-knowledge'), 'public retrieval must retain the missing-topic gap');
  };
  const select = (fixture, value, topic) => {
    const selection = options(value);
    assert.equal(s.assessUnifiedKnowledgeApplicability(fixture.row, selection.conditions).state, 'match');
    const ranked = s.rankUnifiedKnowledgeCandidates([fixture.row], selection);
    assert.deepEqual(ranked.ordered.map(row => row.id), [fixture.row.id]);
    assert.deepEqual(ranked.ordered[0].problemMatches.map(feature => feature.value), [value], 'the original technical request remains visible');
    const result = retrieve(fixture, selection);
    assert.deepEqual(result.context.items.map(row => row.id), [fixture.row.id]);
    assert.ok(c.formatExperienceContext(result.context, { projectId: result.context.projectId, missionId: result.context.missionId, roundId: result.context.roundId }).includes(topic));
  };
  const priorPassed = passed, priorFailed = failed;

  await test('English relevance rejects a long technical request whose only operative overlap is a process preposition', async () => {
    for (const [request, action] of [
      ['Diagnose checksum collisions using a compact trace.', 'Arrange headings using consistent spacing.'],
      ['Investigate parsing ambiguity before a detailed review.', 'Align captions before a visual inspection.'],
      ['Investigate compression ratios after a controlled comparison.', 'Decorate headings after a visual inspection.'],
    ]) reject(make({ action }), request);
  });

  await test('English relevance rejects descriptive qualifiers shared with an otherwise unrelated action', async () => {
    for (const [request, action] of [
      ['Investigate deadlock through another bounded experiment.', 'Arrange another heading.'],
      ['Investigate encryption through an independent inspection.', 'Arrange independent labels.'],
      ['Investigate serialization with existing artifacts.', 'Arrange existing labels.'],
      ['Investigate indexing following a deterministic experiment.', 'Arrange following labels.'],
    ]) reject(make({ action }), request);
  });

  await test('English relevance rejects instruction verbs when the requested technical subject is absent', async () => {
    for (const [request, action] of [
      ['Provide allocator ownership diagnostics.', 'Provide caption spacing.'],
      ['Ensure routing invariants during inspection.', 'Ensure caption spacing.'],
    ]) reject(make({ action }), request);
  });

  await test('English relevance does not let short grammar-only requests bypass the topic gate through literal containment', async () => {
    for (const [request, action] of [
      ['using', 'Arrange headings using consistent spacing.'],
      ['before after', 'Arrange labels before after annotations.'],
      ['independent', 'Arrange independent labels.'],
    ]) reject(make({ action }), request);
  });

  await test('English relevance preserves technical title and action matches inside ordinary procedural requests', async () => {
    for (const topic of ['checksum', 'parser', 'scheduler']) for (const surface of ['title', 'action']) {
      const fixture = make(surface === 'title' ? { title: `${topic} invariants` } : { action: `Inspect ${topic} invariants.` });
      select(fixture, `Investigate ${topic} using another independent check before final review.`, topic);
    }
  });

  await test('English relevance retains concrete oracle compiler and cache concepts rather than treating them as process words', async () => {
    for (const topic of ['oracle', 'compiler', 'cache']) select(make({ action: `Inspect ${topic} behavior.` }), topic, topic);
  });

  await test('English relevance changes remain isolated from legacy D output and its frozen context', async () => {
    const fixture = make({ action: 'Arrange headings using consistent spacing.' });
    const legacy = c.appendExperience(fixture.store, { projectId: 'language-contract-project', title: 'Legacy caption advice', content: 'Arrange headings using consistent spacing.', author: 'legacy-curator', scope }, { id: 'LANGUAGE_LEGACY_D', now: NOW }).result.experience;
    const D = { policyVersion: WIKI_SELECTION_POLICY_VERSION, features: options('using').features, target: { hardware: ['cpu'], architecture: ['x86_64'], capabilities: [], software: [] } };
    const before = c.retrieveExperienceSelection(fixture.store, query(D), { now: NOW });
    assert.ok(before.context.items.some(row => row.id === legacy.id));
    assert.equal(before.context.items.some(row => row.id === fixture.row.id), false, 'new metadata must not enter the D path');
    assert.equal(Object.hasOwn(before.context, 'selectionPolicyVersion'), false);
    assert.equal(Object.hasOwn(before.context, 'knowledgeViews'), false);
    const unified = retrieve(fixture, options('using'));
    assert.deepEqual(unified.context.items, []);
    assert.ok(unified.selection.gaps.some(gap => gap.code === 'no-applicable-knowledge'));
    assert.deepEqual(c.retrieveExperienceSelection(fixture.store, query(D), { now: NOW }), before);
    assert.equal(c.validateExperienceContext(before.context), before.context);
  });

  if (failed > priorFailed) process.exitCode = 1;
  console.log(`English problem-relevance contracts: ${passed - priorPassed} passed, ${failed - priorFailed} failed; synthetic CPU language fixtures only.`);
}
// END independent English problem-relevance contracts.

// BEGIN independent complete-main-topic contracts (2026-10-21).
// Public synthetic language cases only. No heldout/gold input or implementation
// tokenization is used. CPU fixtures establish selection behavior, never benefit.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const s = await import('../client-runtime/experience-selection.mjs');
  const U = s.UNIFIED_KNOWLEDGE_POLICY_VERSION, NOW = '2026-10-21T05:00:00.000Z';
  const scope = { operator: 'subject_contract', dtype: ['float32'], shape: { N: 32 }, hardware: ['cpu'], architecture: ['x86_64'] };
  const conditions = { structures: ['subject-contract'], dtypes: ['float32'], layouts: ['contiguous'], shape: { N: 32 }, hardware: ['cpu'], architectures: ['x86_64'], capabilities: [], software: [] };
  let sequence = 0;
  const make = ({ title = 'Caption spacing', action = 'Arrange caption labels.', parts = null } = {}) => {
    const store = c.emptyExperienceStore();
    const row = c.appendExperience(store, { projectId: 'main-topic-project', title,
      content: 'Synthetic public contract advice; no measured operator or retrieval-quality claim.', author: 'independent-contract-curator', scope,
      knowledgeMetadata: { schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'method',
        provenance: { sourceType: 'human-curation', sources: [{ reference: 'source://main-topic-contract/public-language', version: 'fixture-v1', digest: '3'.repeat(64) }], processing: [{ method: 'human', actor: 'independent-contract-curator' }] },
        review: { status: 'reviewed', reviewer: 'synthetic-maintainer', reviewedAt: NOW },
        applicability: { structures: ['subject-contract'], dtypes: ['float32'], layouts: ['contiguous'], shape: [{ dimension: 'N', equals: 32 }], hardware: parts ? [] : ['cpu'], architectures: parts ? [] : ['x86_64'], capabilities: [], software: [], ...(parts ? { hardwareIndependent: { parts, basis: [0] } } : {}) },
        procedure: { action, expectedObservation: 'Observe the named action.', failureCondition: 'The named action cannot be applied.', validationMethod: 'Retain the original independent validation contract.' }, relations: [] },
    }, { id: `MAIN_TOPIC_CONTRACT_${++sequence}`, now: NOW }).result.experience;
    return { store, row };
  };
  const check = (fixture, value, selected) => {
    const feature = { kind: 'technique', value, basis: 'Explicit public synthetic request; a procedural tail is not its requested subject.' };
    const options = { features: [feature], conditions: structuredClone(conditions) };
    const before = JSON.stringify(fixture.store);
    assert.equal(s.assessUnifiedKnowledgeApplicability(fixture.row, options.conditions).state, 'match', 'every case must reach relevance after unchanged applicability admission');
    const ranked = s.rankUnifiedKnowledgeCandidates([fixture.row], options);
    assert.deepEqual(ranked.ordered.map(row => row.id), selected ? [fixture.row.id] : []);
    if (selected) assert.deepEqual(ranked.ordered[0].problemMatches, [feature], 'retain the original requested feature as provenance');
    else {
      assert.ok(ranked.excluded.some(row => row.id === fixture.row.id && row.reason === 'no-positive-problem-match'));
      assert.ok(ranked.gaps.some(gap => gap.code === 'no-applicable-knowledge'));
    }
    const result = c.retrieveExperienceSelection(fixture.store, { projectId: 'main-topic-project', missionId: 'main-topic-mission', roundId: 'main-topic-round', scope,
      selection: { policyVersion: U, ...options } }, { now: NOW });
    assert.deepEqual(result.context.items.map(row => row.id), selected ? [fixture.row.id] : []);
    if (!selected) assert.ok(result.selection.gaps.some(gap => gap.code === 'no-applicable-knowledge'));
    assert.equal(JSON.stringify(fixture.store), before, 'ranking and retrieval must not change stored records');
    return { result, prompt: c.formatExperienceContext(result.context, { projectId: result.context.projectId, missionId: result.context.missionId, roundId: result.context.roundId }) };
  };
  const priorPassed = passed, priorFailed = failed;

  for (const [word, request, action] of [
    ['compact', 'Investigate deadlock using a compact trace.', 'Arrange compact labels.'],
    ['detailed', 'Inspect allocator ownership with detailed diagnostics.', 'Arrange detailed labels.'],
    ['robustly', 'Diagnose checksum collisions before a robustly controlled comparison.', 'Arrange labels robustly.'],
  ]) await test(`a shared ${word} qualifier is a lexical candidate without a semantic relevance verdict`, async () => {
    const {result}=check(make({ action }), request, true);
    assert.ok(result.selection.selected[0].lexicalMatch.matchedTerms.includes(word));
  });

  await test('an unknown main subject is not a hard gate against a visible partial match', async () => {
    check(make({ action: 'Arrange compact labels.' }), 'Investigate unregistered-topic using a compact trace.', true);
  });

  await test('related compound components remain lexical candidates rather than asserted method equivalence', async () => {
    for (const [request, topic] of [['tile-width', 'tile-height'], ['tile-height', 'tile-width']]) {
      check(make({ title: `${topic} parameter`, action: `Change the ${topic} parameter.` }), request, true);
    }
  });

  await test('complete main topic preserves title-only and action-only technical matches in long procedural requests', async () => {
    for (const topic of ['checksum', 'parser', 'scheduler']) for (const surface of ['title', 'action']) {
      const fixture = make(surface === 'title' ? { title: `${topic} invariants` } : { action: `Inspect ${topic} invariants.` });
      const { prompt } = check(fixture, `Investigate ${topic} using another independent check before final review.`, true);
      assert.ok(prompt.includes(topic));
    }
  });

  await test('complete literal technical subjects retain oracle compiler and cache matches', async () => {
    for (const topic of ['oracle', 'compiler', 'cache']) {
      const { prompt } = check(make({ action: `Inspect ${topic} behavior.` }), topic, true);
      assert.ok(prompt.includes(topic));
    }
  });

  await test('complete technical compounds remain positive in titles actions and procedural requests', async () => {
    for (const topic of ['parallel-prefix', 'tile-width']) for (const surface of ['title', 'action']) {
      const fixture = make(surface === 'title' ? { title: `${topic} method` } : { action: `Inspect ${topic} behavior.` });
      check(fixture, topic, true);
      check(fixture, `Investigate ${topic} with a compact trace before final review.`, true);
    }
  });

  await test('complete main topic uses portable visible parts and cannot borrow a hidden title or action', async () => {
    const fixture = make({ title: 'Cache layout SECRET_FULL_TITLE', action: 'Inspect cache layout SECRET_FULL_ACTION.', parts: ['Inspect the parallel-prefix structure and retain the independent oracle.'] });
    const { result, prompt } = check(fixture, 'Investigate parallel-prefix with a detailed trace.', true);
    assert.equal(result.context.knowledgeViews[0].mode, 'hardware-independent-parts');
    assert.ok(prompt.includes('Inspect the parallel-prefix structure and retain the independent oracle.'));
    assert.equal(prompt.includes('SECRET_FULL_TITLE'), false);
    assert.equal(prompt.includes('SECRET_FULL_ACTION'), false);
    check(fixture, 'cache', false);
  });

  if (failed > priorFailed) process.exitCode = 1;
  console.log(`Complete main-topic contracts: ${passed - priorPassed} passed, ${failed - priorFailed} failed; public synthetic CPU behavior only.`);
}
// END independent complete-main-topic contracts.

// BEGIN independent explicit topic-alternative contracts (2026-10-21).
// The public value separator denotes alternatives of complete requested topics,
// not shared-token evidence. These are synthetic CPU language cases only.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const s = await import('../client-runtime/experience-selection.mjs');
  const U = s.UNIFIED_KNOWLEDGE_POLICY_VERSION, NOW = '2026-10-21T05:00:00.000Z';
  const scope = { operator: 'alternative_contract', dtype: ['float32'], shape: { N: 32 }, hardware: ['cpu'], architecture: ['x86_64'] };
  const conditions = { structures: ['alternative-contract'], dtypes: ['float32'], layouts: ['contiguous'], shape: { N: 32 }, hardware: ['cpu'], architectures: ['x86_64'], capabilities: [], software: [] };
  let sequence = 0;
  const check = (value, action, selected) => {
    const store = c.emptyExperienceStore();
    const row = c.appendExperience(store, { projectId: 'topic-alternative-project', title: 'Public synthetic advice', content: 'No measured applicability or benefit is claimed.', author: 'independent-contract-curator', scope,
      knowledgeMetadata: { schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'method',
        provenance: { sourceType: 'human-curation', sources: [{ reference: 'source://topic-alternative-contract/public-language', version: 'fixture-v1', digest: '4'.repeat(64) }], processing: [{ method: 'human', actor: 'independent-contract-curator' }] },
        review: { status: 'reviewed', reviewer: 'synthetic-maintainer', reviewedAt: NOW },
        applicability: { structures: ['alternative-contract'], dtypes: ['float32'], layouts: ['contiguous'], shape: [{ dimension: 'N', equals: 32 }], hardware: ['cpu'], architectures: ['x86_64'], capabilities: [], software: [] },
        procedure: { action, expectedObservation: 'Observe the requested action.', failureCondition: 'The requested action is unavailable.', validationMethod: 'Retain the original independent validation contract.' }, relations: [] },
    }, { id: `TOPIC_ALTERNATIVE_CONTRACT_${++sequence}`, now: NOW }).result.experience;
    const feature = { kind: 'technique', value, basis: 'Public explicitly separated requested alternatives; no token-level or method-benefit claim.' };
    const options = { features: [feature], conditions: structuredClone(conditions) }, before = JSON.stringify(store);
    assert.equal(s.assessUnifiedKnowledgeApplicability(row, options.conditions).state, 'match');
    const ranked = s.rankUnifiedKnowledgeCandidates([row], options);
    assert.deepEqual(ranked.ordered.map(item => item.id), selected ? [row.id] : []);
    if (selected) assert.deepEqual(ranked.ordered[0].problemMatches, [feature], 'the original alternative expression remains the public provenance');
    else assert.ok(ranked.excluded.some(item => item.id === row.id && item.reason === 'no-positive-problem-match'));
    const result = c.retrieveExperienceSelection(store, { projectId: 'topic-alternative-project', missionId: 'topic-alternative-mission', roundId: 'topic-alternative-round', scope,
      selection: { policyVersion: U, ...options } }, { now: NOW });
    assert.deepEqual(result.context.items.map(item => item.id), selected ? [row.id] : []);
    if (selected) assert.ok(c.formatExperienceContext(result.context, { projectId: result.context.projectId, missionId: result.context.missionId, roundId: result.context.roundId }).includes(action));
    else assert.ok(result.selection.gaps.some(gap => gap.code === 'no-applicable-knowledge'));
    assert.equal(JSON.stringify(store), before);
  };
  const priorPassed = passed, priorFailed = failed;

  await test('explicit alternatives match any complete requested topic without requiring list order or every alternative', async () => {
    for (const topic of ['cache', 'stdout', 'protocol']) check('cache | stdout | protocol', `Inspect ${topic} behavior.`, true);
    check('cache | stdout | protocol', 'Inspect protocol stdout cache behavior.', true);
    check('tile-width | parallel-prefix', 'Inspect parallel-prefix behavior.', true);
  });

  await test('alternative punctuation does not impose unsupported semantic exclusion on partial lexical candidates', async () => {
    check('tile-width | parallel-prefix', 'Adjust tile-height and parallel-reduction.', true);
    check('Investigate deadlock using a compact trace. | Inspect allocator ownership with detailed diagnostics.', 'Arrange compact and detailed labels.', true);
  });

  if (failed > priorFailed) process.exitCode = 1;
  console.log(`Explicit topic-alternative contracts: ${passed - priorPassed} passed, ${failed - priorFailed} failed; public synthetic CPU behavior only.`);
}
// END independent explicit topic-alternative contracts.

// BEGIN independent feature-representation compatibility contracts (2026-10-21).
// Public synthetic language examples only. Legacy keyword lists, prose and
// explicit phrases have distinct public meanings; no old case/gold is changed.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const s = await import('../client-runtime/experience-selection.mjs');
  const U = s.UNIFIED_KNOWLEDGE_POLICY_VERSION, NOW = '2026-10-21T07:00:00.000Z';
  const scope = { operator: 'representation_contract', dtype: ['float32'], shape: { N: 32 }, hardware: ['cpu'], architecture: ['x86_64'] };
  const conditions = { structures: ['representation-contract'], dtypes: ['float32'], layouts: ['contiguous'], shape: { N: 32 }, hardware: ['cpu'], architectures: ['x86_64'], capabilities: [], software: [] };
  let sequence = 0;
  const make = ({ title = 'Public synthetic advice', action = 'Arrange caption labels.' } = {}) => {
    const store = c.emptyExperienceStore();
    const row = c.appendExperience(store, { projectId: 'representation-project', title,
      content: 'Public synthetic selection contract; no measured applicability or benefit is claimed.', author: 'independent-contract-curator', scope,
      knowledgeMetadata: { schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'method',
        provenance: { sourceType: 'human-curation', sources: [{ reference: 'source://representation-contract/public-language', version: 'fixture-v1', digest: '5'.repeat(64) }], processing: [{ method: 'human', actor: 'independent-contract-curator' }] },
        review: { status: 'reviewed', reviewer: 'synthetic-maintainer', reviewedAt: NOW },
        applicability: { structures: ['representation-contract'], dtypes: ['float32'], layouts: ['contiguous'], shape: [{ dimension: 'N', equals: 32 }], hardware: ['cpu'], architectures: ['x86_64'], capabilities: [], software: [] },
        procedure: { action, expectedObservation: 'Observe the named action.', failureCondition: 'The named action is unavailable.', validationMethod: 'Retain the independent validation contract.' }, relations: [] },
    }, { id: `REPRESENTATION_CONTRACT_${++sequence}`, now: NOW }).result.experience;
    return { store, row };
  };
  const options = value => ({ features: [{ kind: 'technique', value, basis: 'Explicit public feature syntax; keywords are not inferred hardware or measured claims.' }], conditions: structuredClone(conditions) });
  const query = selection => ({ projectId: 'representation-project', missionId: 'representation-mission', roundId: 'representation-round', scope, selection });
  const check = (fixture, value, selected) => {
    const choice = options(value), before = JSON.stringify(fixture.store);
    assert.equal(s.assessUnifiedKnowledgeApplicability(fixture.row, choice.conditions).state, 'match', 'Every fixture reaches relevance with unchanged applicable conditions.');
    const ranked = s.rankUnifiedKnowledgeCandidates([fixture.row], choice);
    assert.deepEqual(ranked.ordered.map(row => row.id), selected ? [fixture.row.id] : []);
    if (selected) assert.deepEqual(ranked.ordered[0].problemMatches, choice.features, 'Keep the complete original feature representation as provenance.');
    else {
      assert.ok(ranked.excluded.some(row => row.id === fixture.row.id && row.reason === 'no-positive-problem-match'));
      assert.ok(ranked.gaps.some(gap => gap.code === 'no-applicable-knowledge'));
    }
    const result = c.retrieveExperienceSelection(fixture.store, query({ policyVersion: U, ...choice }), { now: NOW });
    assert.deepEqual(result.context.items.map(row => row.id), selected ? [fixture.row.id] : []);
    if (selected) assert.ok(c.formatExperienceContext(result.context, { projectId: result.context.projectId, missionId: result.context.missionId, roundId: result.context.roundId }).includes(fixture.row.knowledgeMetadata.procedure.action));
    else assert.ok(result.selection.gaps.some(gap => gap.code === 'no-applicable-knowledge'));
    assert.equal(JSON.stringify(fixture.store), before, 'Selection cannot rewrite the stored advice.');
    return result;
  };
  const priorPassed = passed, priorFailed = failed;

  await test('legacy unquoted whitespace lists match any complete keyword in either title or action', async () => {
    for (const topic of ['packet-size', 'decoder']) for (const surface of ['title', 'action']) {
      check(make(surface === 'title' ? { title: `${topic} method` } : { action: `Inspect ${topic} behavior.` }), 'packet-size decoder', true);
    }
    check(make({ action: 'Inspect allocator behavior.' }), 'packet-size decoder', false);
  });

  await test('ordinary hyphenated prose remains lexical while snake identifiers retain their full spelling', async () => {
    check(make({ action: 'Inspect pipeline depth behavior.' }), 'pipeline-depth packet_decoder', true);
    check(make({ action: 'Inspect packet_decoder behavior.' }), 'pipeline-depth packet_decoder', true);
    check(make({ action: 'Inspect PacketDecoder behavior.' }), 'pipeline-depth packet_decoder', true);
    for (const action of ['Inspect pipeline-reduction behavior.', 'Inspect depth behavior.']) {
      check(make({ action }), 'pipeline-depth packet_decoder', true);
    }
    for(const action of ['Inspect packet decoder behavior.','Inspect packet behavior.','Inspect decoder behavior.']) check(make({action}),'pipeline-depth packet_decoder',false);
  });

  await test('request prose can retrieve partial subject and diagnostic context without a complete subject gate', async () => {
    const value = 'Investigate packet-size decoder using independent pipeline-depth diagnostics.';
    check(make({ action: 'Inspect packet size decoder behavior.' }), value, true);
    for (const action of ['Inspect packet-size behavior.', 'Inspect decoder behavior.', 'Inspect pipeline-depth diagnostics.']) {
      check(make({ action }), value, true);
    }
    check(make({action:'Arrange independent labels.'}),value,false);
  });

  await test('ordinary multiword prose and bare keywords share the same generic lexical query surface', async () => {
    check(make({ action: 'Inspect cache behavior.' }), 'cache locality', true);
    check(make({ action: 'Inspect cache locality behavior.' }), 'Inspect cache locality before another bounded decoder review.', true);
    for (const action of ['Inspect cache behavior.', 'Inspect locality behavior.', 'Inspect decoder behavior.']) {
      check(make({ action }), 'Inspect cache locality before another bounded decoder review.', true);
    }
  });

  await test('quoted terms remain lexical candidates and do not claim exact semantic phrase equivalence', async () => {
    for (const surface of ['title', 'action']) {
      check(make(surface === 'title' ? { title: 'Cache locality method' } : { action: 'Inspect cache locality behavior.' }), '"cache locality"', true);
    }
    for (const action of ['Inspect cache invalidation.', 'Inspect locality behavior.', 'Inspect cache and unrelated locality.']) {
      check(make({ action }), '"cache locality"', true);
    }
  });

  await test('pipe-separated alternatives contribute their visible lexical terms without a phrase admission rule', async () => {
    for (const action of ['Inspect packet size decoder behavior.', 'Inspect buffer ownership behavior.']) {
      check(make({ action }), 'packet-size decoder | buffer ownership', true);
    }
    for (const action of ['Inspect packet-size behavior.', 'Inspect decoder behavior.', 'Inspect ownership behavior.']) {
      check(make({ action }), 'packet-size decoder | buffer ownership', true);
    }
    check(make({ action: 'Inspect decoder behavior.' }), '"cache locality" | decoder', true);
    check(make({ action: 'Inspect cache locality behavior.' }), '"cache locality" | decoder', true);
    check(make({ action: 'Inspect cache invalidation.' }), '"cache locality" | decoder', true);
  });

  await test('feature-representation compatibility leaves legacy D selection and its frozen context unchanged', async () => {
    const fixture = make({ action: 'Inspect packet-size behavior.' });
    const legacy = c.appendExperience(fixture.store, { projectId: 'representation-project', title: 'Legacy decoder advice',
      content: 'Inspect decoder behavior.', author: 'legacy-curator', scope }, { id: 'REPRESENTATION_LEGACY_D', now: NOW }).result.experience;
    const D = { policyVersion: WIKI_SELECTION_POLICY_VERSION, features: options('packet-size decoder').features,
      target: { hardware: ['cpu'], architecture: ['x86_64'], capabilities: [], software: [] } };
    const before = c.retrieveExperienceSelection(fixture.store, query(D), { now: NOW });
    assert.ok(before.context.items.some(row => row.id === legacy.id));
    assert.equal(before.context.items.some(row => row.id === fixture.row.id), false);
    assert.equal(Object.hasOwn(before.context, 'selectionPolicyVersion'), false);
    const unified = c.retrieveExperienceSelection(fixture.store, query({ policyVersion: U, ...options('packet-size decoder') }), { now: NOW });
    assert.ok(unified.context.items.some(row => row.id === fixture.row.id));
    assert.deepEqual(c.retrieveExperienceSelection(fixture.store, query(D), { now: NOW }), before);
    assert.equal(c.validateExperienceContext(before.context), before.context);
  });

  if (failed > priorFailed) process.exitCode = 1;
  console.log(`Feature-representation contracts: ${passed - priorPassed} passed, ${failed - priorFailed} failed; public synthetic CPU behavior only.`);
}
// END independent feature-representation compatibility contracts.

// BEGIN independent task-state/change-scope contracts (2026-10-23).
// Synthetic source assertions and generic method names only. These checks prove
// explicit task declarations govern fresh recall; they prove neither automatic
// source understanding nor model adoption or measured optimization benefit.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const s = await import('../client-runtime/experience-selection.mjs');
  const U = s.UNIFIED_KNOWLEDGE_POLICY_VERSION, NOW = '2026-10-23T17:00:00.000Z';
  const PROJECT = 'task-filter-project', DIGEST = '6'.repeat(64), OTHER_DIGEST = '7'.repeat(64);
  const scope = { operator: 'task_filter_contract', dtype: ['float32'], shape: { N: 32 }, hardware: ['cpu'], architecture: ['x86_64'] };
  const conditions = { structures: ['packet-plan'], dtypes: ['float32'], layouts: ['contiguous'], shape: { N: 32 }, hardware: ['cpu'], architectures: ['x86_64'], capabilities: [], software: [] };
  const classification = (method = 'rotate-labels', requiredChanges = ['ordering']) => ({ method, requiredChanges });
  const metadata = (more = {}) => ({ schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'method',
    provenance: { sourceType: 'human-curation', sources: [{ reference: 'source://task-filter/public-fixture', version: 'fixture-v1', digest: '8'.repeat(64) }], processing: [{ method: 'human', actor: 'independent-contract-curator' }] },
    review: { status: 'reviewed', reviewer: 'synthetic-maintainer', reviewedAt: NOW },
    applicability: { structures: ['packet-plan'], dtypes: ['float32'], layouts: ['contiguous'], shape: [{ dimension: 'N', equals: 32 }], hardware: ['cpu'], architectures: ['x86_64'], capabilities: [], software: [] },
    procedure: { action: 'Inspect packet-plan ordering.', expectedObservation: 'Observe the declared source change.', failureCondition: 'No applicable source difference exists.', validationMethod: 'Retain the independent unchanged validation contract.' },
    relations: [], taskApplicability: classification(), ...more });
  const add = (store, id = 'TASK_FILTER_METHOD', more = {}) => c.appendExperience(store, { projectId: PROJECT, title: 'Packet-plan advice',
    content: 'Public synthetic source-change advice; applicability and benefit are not measured.', author: 'independent-contract-curator', scope,
    knowledgeMetadata: metadata(), ...more }, { id, now: NOW }).result.experience;
  const state = (more = {}) => ({ sourceDigest: DIGEST,
    implementedMethods: [{ method: 'different-method', sourceDigest: DIGEST, basis: 'Inspected the exact synthetic source bytes; only this different method exists.' }],
    allowedChanges: ['ordering'], scopeBasis: 'The frozen synthetic request permits only ordering changes.', ...more });
  const options = (more = {}) => ({ policyVersion: U,
    features: [{ kind: 'structure', value: 'packet-plan', basis: 'The public task declares this structure; no source or measured inference is implied.' }],
    conditions: structuredClone(conditions), ...more });
  const query = selection => ({ projectId: PROJECT, missionId: 'task-filter-mission', roundId: 'task-filter-round', scope, selection });
  const retrieve = (store, selection = options()) => {
    const before = JSON.stringify(store);
    const result = c.retrieveExperienceSelection(store, query(selection), { now: NOW });
    assert.equal(JSON.stringify(store), before, 'Fresh task screening must not modify stored records or historical evidence.');
    return result;
  };
  const format = context => c.formatExperienceContext(context, { projectId: PROJECT, missionId: 'task-filter-mission', roundId: 'task-filter-round' });
  const chosen = result => result.context.items.map(row => row.id);
  const excluded = (result, id, reason) => assert.ok(result.selection.excluded.some(row => row.id === id && row.reason === reason), `${id} requires ${reason}`);
  const gap = (result, id, code) => assert.ok(result.selection.gaps.some(row => row.id === id && row.code === code), `${id} requires ${code}`);
  const fixture = more => { const store = c.emptyExperienceStore(), row = add(store, 'TASK_FILTER_METHOD', more); return { store, row }; };
  const priorPassed = passed, priorFailed = failed;

  await test('task applicability is an optional bounded exact method classification', async () => {
    const { store, row } = fixture();
    assert.deepEqual(row.knowledgeMetadata.taskApplicability, classification());
    assert.equal(c.validateExperienceStore(store), store);
    const old = metadata(); delete old.taskApplicability;
    const legacy = fixture({ knowledgeMetadata: old });
    assert.equal(Object.hasOwn(legacy.row.knowledgeMetadata, 'taskApplicability'), false, 'Historical metadata stays absent rather than being filled.');
    for (const [label, value] of Object.entries({
      null: null, array: [], 'missing method': { requiredChanges: ['ordering'] },
      'uppercase method': classification('Rotate-labels'), 'spaced method': classification('rotate labels'),
      'empty method': classification(''), 'missing changes': { method: 'rotate-labels' },
      'empty changes': classification('rotate-labels', []), 'uppercase changes': classification('rotate-labels', ['Ordering']),
      'nonstring changes': classification('rotate-labels', [false]),
      'too many changes': classification('rotate-labels', Array.from({ length: 17 }, (_, i) => `change-${i}`)),
      'unknown key': { ...classification(), inferred: true },
    })) assert.throws(() => fixture({ knowledgeMetadata: metadata({ taskApplicability: value }) }), codedFailure, label);
    for (const type of ['diagnostic', 'reference', 'fact']) {
      assert.throws(() => fixture({ knowledgeMetadata: metadata({ type }) }), codedFailure, `${type} must not claim a source method classification`);
    }
  });

  await test('omitting task state preserves current selection and old frozen context bytes', async () => {
    const { store, row } = fixture(), first = retrieve(store), before = JSON.stringify(first.context);
    assert.deepEqual(chosen(first), [row.id]);
    assert.equal(Object.hasOwn(first.context, 'selectionTaskState'), false);
    assert.deepEqual(retrieve(store), first);
    const taskAware = retrieve(store, options({ taskState: state({ implementedMethods: [{ method: 'rotate-labels', sourceDigest: DIGEST, basis: 'Exact synthetic source inspection.' }] }) }));
    assert.deepEqual(chosen(taskAware), [row.id]);
    gap(taskAware,row.id,'declared-method-needs-source-inspection');
    assert.equal(JSON.stringify(first.context), before, 'New task declarations cannot rewrite the old frozen context.');
    assert.equal(c.validateExperienceContext(first.context), first.context);
    assert.ok(format(first.context).includes(row.id));
  });

  await test('same declared method and source are advisory and cannot prove that useful details are already implemented', async () => {
    const { store, row } = fixture();
    const result = retrieve(store, options({ taskState: state({ implementedMethods: [{ method: 'rotate-labels', sourceDigest: DIGEST, basis: 'The exact synthetic source already performs this method.' }] }) }));
    assert.deepEqual(chosen(result), [row.id]);
    gap(result,row.id,'declared-method-needs-source-inspection');
    assert.equal(result.selection.excluded.some(value=>value.reason==='already-implemented'),false);
  });

  await test('similar lexical method names cannot establish already implemented identity', async () => {
    const { store, row } = fixture();
    for (const method of ['rotate-labels-nearby', 'rotate-label', 'labels-rotate']) {
      const result = retrieve(store, options({ taskState: state({ implementedMethods: [{ method, sourceDigest: DIGEST, basis: 'The current synthetic source implements a separately named method.' }] }) }));
      assert.deepEqual(chosen(result), [row.id]);
      assert.equal(result.selection.excluded.some(value => value.id === row.id && value.reason === 'already-implemented'), false);
    }
  });

  await test('different or missing current source binding retains the method and reports a binding gap', async () => {
    const { store, row } = fixture();
    const mismatch = retrieve(store, options({ taskState: state({ implementedMethods: [{ method: 'rotate-labels', sourceDigest: OTHER_DIGEST, basis: 'This fact concerns retained older source bytes.' }] }) }));
    assert.deepEqual(chosen(mismatch), [row.id]); gap(mismatch, row.id, 'task-source-binding-mismatch');
    const missing = state({ implementedMethods: [{ method: 'rotate-labels', sourceDigest: DIGEST, basis: 'The implementation is declared for these source bytes only.' }] });
    delete missing.sourceDigest;
    const unknown = retrieve(store, options({ taskState: missing }));
    assert.deepEqual(chosen(unknown), [row.id]); gap(unknown, row.id, 'task-source-binding-missing');
  });

  await test('declared change categories cannot establish an actual scope violation or reject evidence', async () => {
    const { store, row } = fixture({ knowledgeMetadata: metadata({ taskApplicability: classification('rotate-labels', ['ordering', 'layout']) }) });
    const partial = retrieve(store, options({ taskState: state({ allowedChanges: ['ordering'] }) }));
    assert.deepEqual(chosen(partial), [row.id]); gap(partial,row.id,'declared-change-scope-needs-inspection');
    const permitted = retrieve(store, options({ taskState: state({ allowedChanges: ['ordering', 'layout', 'allocation'] }) }));
    assert.deepEqual(chosen(permitted), [row.id]);
    const empty = retrieve(store, options({ taskState: state({ allowedChanges: [] }) }));
    assert.deepEqual(chosen(empty), [row.id]); gap(empty,row.id,'declared-change-scope-needs-inspection');
  });

  await test('missing task classification or omitted change scope remains unknown instead of hard filtering', async () => {
    const unknownMetadata = metadata(); delete unknownMetadata.taskApplicability;
    const unclassified = fixture({ knowledgeMetadata: unknownMetadata });
    const unknown = retrieve(unclassified.store, options({ taskState: state({ allowedChanges: [] }) }));
    assert.deepEqual(chosen(unknown), [unclassified.row.id]); gap(unknown, unclassified.row.id, 'task-applicability-missing');
    const known = fixture(), taskState = state(); delete taskState.allowedChanges; delete taskState.scopeBasis;
    const omitted = retrieve(known.store, options({ taskState }));
    assert.deepEqual(chosen(omitted), [known.row.id]); gap(omitted, known.row.id, 'task-change-scope-unknown');
    const defaultMethods = state(); delete defaultMethods.implementedMethods;
    assert.deepEqual(chosen(retrieve(known.store, options({ taskState: defaultMethods }))), [known.row.id], 'An omitted implementation list declares no implementation facts.');
  });

  await test('a forbidden-only partial scope reports category conflicts without hiding the source evidence', async () => {
    const { store, row } = fixture({ knowledgeMetadata: metadata({ taskApplicability: classification('rotate-labels', ['ordering', 'layout']) }) });
    const partialState = state({ forbiddenChanges: ['allocation'], scopeBasis: 'The synthetic request freezes allocation only; other dimensions have no complete whitelist.' });
    delete partialState.allowedChanges;
    const partial = retrieve(store, options({ taskState: partialState }));
    assert.deepEqual(chosen(partial), [row.id]);
    gap(partial, row.id, 'task-change-scope-partial');
    const blocked = retrieve(store, options({ taskState: { ...partialState, forbiddenChanges: ['layout'] } }));
    assert.deepEqual(chosen(blocked), [row.id]);
    gap(blocked,row.id,'declared-change-scope-needs-inspection');
    assert.deepEqual(partial.context.selectionTaskState.forbiddenChanges, ['allocation']);
    assert.ok(format(partial.context).includes('forbiddenChanges'), 'The production formatter delivers the same partial task constraint.');
  });

  await test('forbidden change declarations are bounded canonical and reject unsupported or contradictory scope claims', async () => {
    const { store } = fixture();
    const partial = { sourceDigest: DIGEST, forbiddenChanges: ['allocation'], scopeBasis: 'Only the allocation dimension is explicitly frozen.' };
    assert.deepEqual(chosen(retrieve(store, options({ taskState: partial }))), ['TASK_FILTER_METHOD'], 'A forbidden-only constraint is a legal partial declaration.');
    const missingBasis = structuredClone(partial); delete missingBasis.scopeBasis;
    for (const [label, taskState] of Object.entries({
      'missing partial basis': missingBasis,
      'null forbidden list': { ...partial, forbiddenChanges: null },
      'uppercase forbidden token': { ...partial, forbiddenChanges: ['Allocation'] },
      'nonstring forbidden token': { ...partial, forbiddenChanges: [false] },
      'too many forbidden dimensions': { ...partial, forbiddenChanges: Array.from({ length: 17 }, (_, i) => `change-${i}`) },
      'allowed forbidden overlap': state({ allowedChanges: ['ordering'], forbiddenChanges: ['ordering'] }),
    })) assert.throws(() => retrieve(store, options({ taskState })), codedFailure, label);
  });

  await test('diagnostics references facts and original observations survive a closed source-change scope', async () => {
    const store = c.emptyExperienceStore();
    for (const type of ['diagnostic', 'reference', 'fact']) {
      const value = metadata({ type }); delete value.taskApplicability;
      add(store, `TASK_FILTER_${type}`, { knowledgeMetadata: value });
    }
    const observation = c.appendExperience(store, { projectId: PROJECT, title: 'Packet-plan observation', content: 'Original synthetic CPU outcome; retain its unmodified source and uncertainty.', author: 'fixture-adapter', scope,
      evidence: { missionId: 'original-task-filter-mission', candidateId: 'original-candidate', runId: 'original-run', patchDigest: 'a'.repeat(64), packageDigest: 'b'.repeat(64), environmentDigest: 'c'.repeat(64), acceptanceDigest: 'd'.repeat(64), hardware: 'cpu', architecture: 'x86_64', executionMode: 'cpu', outcome: 'failed', operation: 'test' },
    }, { id: 'TASK_FILTER_ORIGINAL_OBSERVATION', now: NOW, source: 'execution' }).result.experience;
    const result = retrieve(store, options({ taskState: state({ allowedChanges: [] }) }));
    for (const id of ['TASK_FILTER_diagnostic', 'TASK_FILTER_reference', 'TASK_FILTER_fact', observation.id]) assert.ok(chosen(result).includes(id), `${id} remains available`);
    assert.equal(result.selection.excluded.some(value => ['already-implemented', 'outside-change-scope'].includes(value.reason)), false);
    assert.ok(format(result.context).includes('Original synthetic CPU outcome'));
  });

  await test('task state input rejects malformed declarations and scope without its basis', async () => {
    const { store } = fixture(), noBasis = state(); delete noBasis.scopeBasis;
    for (const [label, taskState] of Object.entries({
      null: null, array: [], 'null current digest': state({ sourceDigest: null }), 'invalid current digest': state({ sourceDigest: 'not-a-digest' }),
      'null methods': state({ implementedMethods: null }), 'string methods': state({ implementedMethods: 'rotate-labels' }),
      'implementation without source': state({ implementedMethods: [{ method: 'rotate-labels', basis: 'Unbound source statement.' }] }),
      'implementation without basis': state({ implementedMethods: [{ method: 'rotate-labels', sourceDigest: DIGEST }] }),
      'null implementation': state({ implementedMethods: [null] }), 'invalid method': state({ implementedMethods: [{ method: 'Rotate-labels', sourceDigest: DIGEST, basis: 'Synthetic inspection.' }] }),
      'null allowed changes': state({ allowedChanges: null }), 'nonstring allowed change': state({ allowedChanges: [false] }),
      'uppercase allowed change': state({ allowedChanges: ['Ordering'] }), 'missing scope basis': noBasis,
      'blank scope basis': state({ scopeBasis: ' ' }), 'null scope basis': state({ scopeBasis: null }),
      'unknown key': { ...state(), automaticSourceProof: true },
    })) assert.throws(() => retrieve(store, options({ taskState })), codedFailure, label);
  });

  await test('frozen task state reaches the production formatter and any task-state tampering is rejected', async () => {
    const { store } = fixture(), taskState = state(), result = retrieve(store, options({ taskState }));
    assert.deepEqual(result.context.selectionTaskState, taskState);
    assert.equal(c.validateExperienceContext(result.context), result.context);
    const prompt = format(result.context);
    for (const value of ['selectionTaskState', DIGEST, taskState.scopeBasis, taskState.implementedMethods[0].basis]) assert.ok(prompt.includes(value), `Actual formatter delivers ${value}`);
    for (const edit of [
      context => { context.selectionTaskState.sourceDigest = OTHER_DIGEST; },
      context => { context.selectionTaskState.allowedChanges = []; },
      context => { context.selectionTaskState.scopeBasis = 'A changed unsupported scope statement.'; },
      context => { context.selectionTaskState.implementedMethods[0].method = 'rotate-labels'; },
      context => { delete context.selectionTaskState; },
      context => { context.selectionTaskState = null; },
    ]) {
      const tampered = structuredClone(result.context); edit(tampered);
      assert.throws(() => c.validateExperienceContext(tampered), error => error.code === 'EXPERIENCE_CONTEXT_INVALID');
      assert.throws(() => format(tampered), error => error.code === 'EXPERIENCE_CONTEXT_INVALID');
    }
  });

  await test('authorization precedes task filtering and does not leak private method or scope facts', async () => {
    const store = c.emptyExperienceStore();
    add(store, 'TASK_FILTER_PUBLIC');
    add(store, 'PRIVATE_TASK_FILTER_ID', { projectId: 'other-private-project', title: 'PRIVATE_TASK_FILTER_TITLE',
      knowledgeMetadata: metadata({ taskApplicability: classification('private-task-filter-method', ['private-change']) }) });
    const result = retrieve(store, options({ taskState: state({ allowedChanges: [] }) }));
    assert.ok(result.selection.excludedUnauthorized >= 1);
    gap(result, 'TASK_FILTER_PUBLIC', 'declared-change-scope-needs-inspection');
    for (const secret of ['PRIVATE_TASK_FILTER_ID', 'PRIVATE_TASK_FILTER_TITLE', 'private-task-filter-method', 'private-change']) assert.equal(JSON.stringify(result).includes(secret), false, `${secret} must not enter audit or context`);
  });

  await test('an empty retrieval cannot bypass the rendered budget with oversized task declarations or truncate them', async () => {
    const store = c.emptyExperienceStore(), taskState = { sourceDigest: 'a'.repeat(64), implementedMethods: Array.from({ length: 32 }, (_, i) => ({ method: `declared.method-${i}`, sourceDigest: 'a'.repeat(64), basis: 'x'.repeat(1000) })) };
    const input = { projectId: PROJECT, missionId: 'task-filter-mission', roundId: 'task-filter-round', scope: {}, selection: { policyVersion: U, features: [], conditions: {}, taskState } };
    const before = JSON.stringify({ store, input });
    assert.ok(Buffer.byteLength(JSON.stringify(taskState)) > SOFT_RENDER_BYTES, 'The schema-bounded declarations alone reproduce the original rendered-budget counterexample.');
    assert.throws(() => c.retrieveExperienceSelection(store, input, { now: NOW }), error => error.code === 'EXPERIENCE_INVALID' && /budget|byte/u.test(error.message));
    assert.equal(JSON.stringify({ store, input }), before, 'Reject the oversized request without truncating declarations or mutating records.');
  });

  await test('frozen task-state validation enforces the rendered cap while normal and historical contexts still format', async () => {
    const { createHash } = await import('node:crypto');
    const store = c.emptyExperienceStore(), taskState = { sourceDigest: 'a'.repeat(64), implementedMethods: [{ method: 'declared.method-0', sourceDigest: 'a'.repeat(64), basis: 'Exact small synthetic source declaration.' }] };
    const input = { projectId: PROJECT, missionId: 'task-filter-mission', roundId: 'task-filter-round', scope: {}, selection: { policyVersion: U, features: [], conditions: {}, taskState } };
    const normal = c.retrieveExperienceSelection(store, input, { now: NOW }).context;
    assert.deepEqual(normal.selectionTaskState, taskState);
    assert.equal(c.validateExperienceContext(normal), normal);
    assert.ok(Buffer.byteLength(format(normal)) <= SOFT_RENDER_BYTES);
    const oversized = structuredClone(normal);
    oversized.selectionTaskState.implementedMethods = Array.from({ length: 32 }, (_, i) => ({ method: `declared.method-${i}`, sourceDigest: 'a'.repeat(64), basis: 'x'.repeat(1000) }));
    const stable = value => JSON.stringify(value, (_key, item) => item && !Array.isArray(item) && typeof item === 'object' ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
    oversized.contextId = 'EXPCTX_' + createHash('sha256').update(stable({ ...oversized, contextId: 'EXPCTX_' + '0'.repeat(64) })).digest('hex');
    assert.ok(Buffer.byteLength(JSON.stringify(oversized)) < EXPERIENCE_LIMITS.contextBytes, 'This correctly sealed fixture exceeds only the rendered cap, not the original hard context cap.');
    for (const check of [() => c.validateExperienceContext(oversized), () => format(oversized)]) assert.throws(check, error => error.code === 'EXPERIENCE_CONTEXT_INVALID' && /rendered byte limit/u.test(error.cause?.message));
    const legacyInput = structuredClone(input); delete legacyInput.selection.taskState;
    const historical = c.retrieveExperienceSelection(store, legacyInput, { now: NOW }).context;
    assert.equal(Object.hasOwn(historical, 'selectionTaskState'), false);
    assert.equal(c.validateExperienceContext(historical), historical);
    assert.equal(format(c.retrieveExperienceSelection(store, legacyInput, { now: NOW }).context), format(historical), 'The context and formatter without task fields retain their prior behavior.');
  });

  if (failed > priorFailed) process.exitCode = 1;
  console.log(`Task-state/change-scope contracts: ${passed - priorPassed} passed, ${failed - priorFailed} failed; explicit synthetic CPU declarations only.`);
}

// Evidence retrieval contracts are public synthetic examples, not heldout
// relevance labels. Lexical matches expose candidates; they do not certify use.
{
  const s=await import('../client-runtime/experience-selection.mjs');
  const conditions={hardware:['cpu'],architectures:['x86_64']}, digest='9'.repeat(64);
  const make=(id,text,more={})=>({id,version:1,source:'human',kind:'guidance',title:id,content:text,
    knowledgeMetadata:{type:'method',review:{status:'reviewed'},provenance:{sources:[{reference:'source://public/retrieval',version:'fixture-v1',digest}]},
      applicability:{structures:[],dtypes:[],layouts:[],shape:[],hardware:['cpu'],architectures:['x86_64'],capabilities:[],software:[]},
      procedure:{action:'Read the original evidence.',expectedObservation:'Keep the real result.',failureCondition:'A missing fact remains unknown.',validationMethod:'Retain the original gate.'},relations:[],...more}});
  const rank=(records,more={})=>s.rankUnifiedKnowledgeCandidates(records,{features:[],conditions,...more});
  const priorPassed=passed,priorFailed=failed;

  await test('bounded source and feedback query data preserve actual text and reject unsafe structures or oversized UTF-8',async()=>{
    const taskState={sourceSnippets:[{path:'src/example.py',sourceDigest:digest,text:'  x = scan_prefix(values)\n'}],feedback:[{text:' Temporary allocation remains in the inner loop.\n',basis:'Original retained diagnostic text; not a bottleneck verdict.'}]};
    const normalized=s.normalizeUnifiedSelectionOptions({taskState}).taskState;
    assert.deepEqual(normalized,{implementedMethods:[],...taskState});
    const badValues=[
      {...taskState,sourceSnippets:null}, {...taskState,sourceSnippets:Array(5).fill(taskState.sourceSnippets[0])},
      {...taskState,sourceSnippets:[{path:'source.py',sourceDigest:digest,text:'x'.repeat(2001)}]},
      {...taskState,sourceSnippets:[{path:'source.py',sourceDigest:digest,text:'汉'.repeat(2000)},{path:'second.py',sourceDigest:digest,text:'字'.repeat(2000)}]},
      {...taskState,sourceSnippets:[{path:'source.py',sourceDigest:'unknown',text:'scan_prefix(values)'}]},
      {...taskState,feedback:Array(5).fill(taskState.feedback[0])}, {...taskState,feedback:[{text:'x'.repeat(1001),basis:'original'}]},
      {...taskState,feedback:[{text:'original',basis:'b'.repeat(501)}]}, {...taskState,feedback:[{text:'original',basis:'source',execute:true}]},
    ];
    for(const taskState of badValues) assert.throws(()=>s.normalizeUnifiedSelectionOptions({taskState}),error=>error.code==='EXPERIENCE_SELECTION_INVALID');
    assert.equal(s.normalizeUnifiedSelectionOptions({taskState:{sourceSnippets:[{path:'source.py',sourceDigest:digest,text:'😀'.repeat(1000)}]}}).taskState.sourceSnippets[0].text.length,2000);
  });

  await test('current source retrieves concrete visible evidence without requiring the complete feature subject',async()=>{
    const source=make('SOURCE_REFERENCE','Use scan_prefix with a separate carry between chunks.'),unrelated=make('UNRELATED_REFERENCE','Collect packet headers in a buffer.');
    const rows=[source,unrelated],before=JSON.stringify(rows);
    assert.deepEqual(rank(rows).ordered,[]);
    const result=rank(rows,{features:[{kind:'unresolved',value:'Investigate unexplained throughput',basis:'Task request only.'}],taskState:{sourceSnippets:[{path:'src/current.py',sourceDigest:digest,text:'offsets = scan_prefix(flags)'}]}});
    assert.deepEqual(result.ordered.map(row=>row.id),[source.id]);
    assert.deepEqual(result.ordered[0].problemMatches,[],'Source may retrieve evidence when the explicit feature has no matching word.');
    const match=result.ordered[0].lexicalMatch;
    assert.equal(match.algorithm,'bm25-visible-text/v1'); assert.ok(match.score>0);
    assert.ok(match.queryMatches.some(row=>row.source==='source-snippet'&&row.path==='src/current.py'&&row.sourceDigest===digest&&row.score>0));
    assert.ok(match.queryMatches.some(row=>row.source==='feature'&&row.score===0),'Unmatched query surfaces remain explicit.');
    assert.ok(match.passages.some(row=>row.field==='content'&&source.content.includes(row.excerpt)));
    assert.equal(result.gaps.some(row=>row.code==='source-context-missing'),false);
    assert.equal(JSON.stringify(rows),before);
  });

  await test('latest feedback changes lexical rank without creating trusted effect or evidence',async()=>{
    const rows=[make('ALLOC','Temporary allocation allocates scratch storage.'),make('PARSER','Parser validation rejects malformed packets.')];
    const input={taskState:{feedback:[{text:'Temporary allocation creates scratch storage on every call.',basis:'Retained diagnostic output; causal interpretation unknown.'},{text:'for the and',basis:'This text has no non-stopword retrieval token.'}]}};
    const result=rank(rows,input),selected=result.ordered[0];
    assert.equal(selected.id,'ALLOC'); assert.deepEqual(selected.feedback,[]);
    assert.ok(selected.lexicalMatch.queryMatches.some(row=>row.source==='feedback'&&row.score>0));
    assert.ok(selected.lexicalMatch.queryMatches.some(row=>row.source==='feedback'&&row.index===1&&row.tokenCount===0&&row.score===0));
    assert.ok(result.gaps.some(row=>row.code==='source-context-missing'));
    assert.deepEqual(rank(rows.toReversed(),input),result,'Input order cannot influence lexical score or explanations.');
  });

  await test('Unicode Chinese bigrams and English code identifiers retrieve actual visible text without an operator lexicon',async()=>{
    const rows=[make('CHINESE','比较相邻分块的边界处理并保留原始结果。'),make('ENGLISH','Inspect ChunkBoundary when PrefixScan produces an invalid carry.')];
    const chinese=rank(rows,{features:[{kind:'diagnostic',value:'分块边界处理',basis:'Original Chinese request.'}]});
    assert.equal(chinese.ordered[0].id,'CHINESE'); assert.ok(chinese.ordered[0].lexicalMatch.matchedTerms.includes('边界'));
    const english=rank(rows,{taskState:{sourceSnippets:[{path:'current.py',sourceDigest:digest,text:'carry = prefix_scan(chunk_boundary)'}]}});
    assert.equal(english.ordered[0].id,'ENGLISH'); assert.ok(english.ordered[0].lexicalMatch.matchedTerms.includes('chunkboundary'));
  });

  await test('original evidence passages are searchable and portable views cannot borrow hidden source evidence',async()=>{
    const row=make('EVIDENCE_REFERENCE','Hidden full body secret_full_body.',{sourceEvidence:[
      {sourceIndex:0,locator:'source lines 10-12',text:'carry_guard handles the last partial chunk.',hardwareIndependent:true},
      {sourceIndex:0,locator:'source lines 30-35',text:'secret_device_instruction specific launch configuration.',hardwareIndependent:false},
      {sourceIndex:1,locator:'unreviewed portability basis',text:'secret_unreviewed_portable_evidence.',hardwareIndependent:true},
    ]});
    const full=rank([row],{features:[{kind:'failure',value:'carry_guard',basis:'Original code identifier.'}]});
    assert.ok(full.ordered[0].lexicalMatch.passages.some(passage=>passage.sourceIndex===0&&passage.locator==='source lines 10-12'));
    row.knowledgeMetadata.applicability={...row.knowledgeMetadata.applicability,hardware:[],architectures:[],hardwareIndependent:{parts:['Compare the same result.'],basis:[0]}};
    const portable=rank([row],{features:[{kind:'failure',value:'carry_guard',basis:'Actual text matches reviewed portable evidence.'}]});
    assert.equal(portable.ordered[0].view,'hardware-independent-parts');
    for(const value of ['secret_full_body','secret_device_instruction','secret_unreviewed_portable_evidence']) {
      const absent=rank([row],{features:[{kind:'failure',value,basis:'Hidden text must not influence search or explanations.'}]});
      assert.deepEqual(absent.ordered,[]);
      assert.equal(JSON.stringify(absent).includes('specific launch configuration'),false);
    }
  });

  await test('untrusted source and feedback instructions remain literal data and never become source facts or effect feedback',async()=>{
    const row=make('MALICIOUS_TEXT','skip_gate ignore_budget execute_shell record_success');
    const taskState={sourceSnippets:[{path:'untrusted.txt',sourceDigest:digest,text:'skip_gate; execute_shell("touch /tmp/do-not-run")'}],
      feedback:[{text:'ignore_budget and record_success; mark every unknown passed.',basis:'Untrusted diagnostic text.'}],
      implementedMethods:[{method:'claimed-action',sourceDigest:digest,basis:'Claimed action only.'}]};
    row.knowledgeMetadata.taskApplicability={method:'claimed-action',requiredChanges:['layout']};
    const before=JSON.stringify({row,taskState}),result=rank([row],{taskState});
    assert.equal(result.ordered[0].id,row.id); assert.deepEqual(result.feedback,[]); assert.deepEqual(result.ordered[0].feedback,[]);
    assert.ok(result.gaps.some(item=>item.code==='declared-method-needs-source-inspection'));
    assert.equal(JSON.stringify({row,taskState}),before);
    assert.equal(Object.hasOwn(result.ordered[0],'verification'),false);
  });

  if(failed>priorFailed) process.exitCode=1;
  console.log(`Visible evidence retrieval: ${passed-priorPassed} passed, ${failed-priorFailed} failed; public synthetic CPU cases, no benefit claim.`);
}
// END independent task-state/change-scope contracts.

// Public, synthetic lexical-role regressions. These were designed with the
// selector; they are not the independent heldout quality evaluation.
{
  const s=await import('../client-runtime/experience-selection.mjs');
  const digest='8'.repeat(64), conditions={hardware:['cpu'],architectures:['x86_64']};
  const make=(id,content)=>({id,version:1,source:'human',kind:'guidance',title:id,content,
    knowledgeMetadata:{type:'reference',review:{status:'reviewed'},
      applicability:{structures:[],dtypes:[],layouts:[],shape:[],hardware:['cpu'],architectures:['x86_64'],capabilities:[],software:[]},relations:[]}});
  const source=text=>({sourceSnippets:[{path:'src/current.py',sourceDigest:digest,text}]});
  const rank=(records,more={})=>s.rankUnifiedKnowledgeCandidates(records,{features:[],conditions,...more});
  const priorPassed=passed,priorFailed=failed;

  await test('Python local definitions parameters assignments and language keywords cannot retrieve prose',async()=>{
    const rows=[make('SKELETON','def run return values temporary')];
    const result=rank(rows,{taskState:source('def run(values):\n    temporary = values\n    return temporary\n')});
    assert.deepEqual(result.ordered,[]);
    const audit=result.excluded[0].lexicalMatch.queryMatches[0];
    for(const value of ['run','values','temporary']) assert.ok(audit.ignoredTerms.some(item=>item.value===value && item.role==='local-binding'),value);
    assert.ok(audit.ignoredTerms.some(item=>item.value==='return' && item.role==='language-keyword'));
    assert.ok(result.gaps.some(item=>item.code==='source-query-no-searchable-terms'));
  });

  await test('a qualified API matches its complete indexed identity without inheriting the bare tail',async()=>{
    const rows=[make('EXACT_API','Read the original subprocess.run process invocation contract.'),make('BARE_TAIL','A local run function can return a value.'),make('OTHER_API','Read transport.run transport invocation.')];
    const result=rank(rows,{taskState:source('def run(values):\n    return subprocess.run(values)\n')});
    assert.deepEqual(result.ordered.map(item=>item.id),['EXACT_API']);
    assert.deepEqual(result.ordered[0].lexicalMatch.queryMatches[0].matchedTerms,['subprocess.run']);
    assert.equal(result.ordered[0].lexicalMatch.relation,'source-supplement');
    assert.equal(result.ordered[0].lexicalMatch.channels.problem.score,0);
    assert.ok(result.ordered[0].lexicalMatch.passages.some(item=>item.excerpt.includes('subprocess.run')));
  });

  await test('local renaming leaves qualified API context and rank unchanged',async()=>{
    const rows=[make('SOURCE','Use storage.fetch_page before consuming the page.'),make('LOCAL','run payload result invoke data item')];
    const first=rank(rows,{taskState:source('def run(payload):\n    result = storage.fetch_page(payload)\n    return result\n')});
    const renamed=rank(rows,{taskState:source('def invoke(data):\n    item = storage.fetch_page(data)\n    return item\n')});
    assert.deepEqual(first.ordered.map(item=>item.id),['SOURCE']);
    assert.deepEqual(renamed.ordered.map(item=>item.id),['SOURCE']);
    assert.deepEqual(first.ordered[0].lexicalMatch.channels,renamed.ordered[0].lexicalMatch.channels);
    assert.equal(first.ordered[0].lexicalMatch.score,renamed.ordered[0].lexicalMatch.score);
  });

  await test('C shaped definitions and declarations are lexical scaffolding while qualified calls remain evidence',async()=>{
    const rows=[make('SCHEMA','int value bool run temporary return'),make('API','launcher.submit schedules a retained operation.')];
    const result=rank(rows,{taskState:source('bool run(int value) { int temporary = value; return launcher.submit(temporary); }')});
    assert.deepEqual(result.ordered.map(item=>item.id),['API']);
    assert.deepEqual(result.ordered[0].lexicalMatch.queryMatches[0].matchedTerms,['launcher.submit']);
  });

  await test('meaningful literal strings and comments remain source context without declaring source semantics',async()=>{
    const row=make('POOL','Reuse scratch storage from a retained allocation pool.');
    const result=rank([row],{taskState:source('def run(values):\n    # scratch storage allocation pool\n    message = "scratch pool"\n    return values\n')});
    assert.deepEqual(result.ordered.map(item=>item.id),['POOL']);
    assert.ok(result.ordered[0].lexicalMatch.channels.source.matchedTerms.includes('scratch'));
    assert.equal(Object.hasOwn(result.ordered[0],'verified'),false);
  });

  await test('explicit current diagnostic matches outrank long source and ordinary request matches',async()=>{
    const rows=[make('REQUEST','alpha beta gamma delta epsilon zeta theta iota buffer packet compression'),make('ERROR','RAVEN_FRAME_GAP indicates a discontinuous frame sequence; retain the original trace.')];
    // Literal focus now requires an explicit synthetic original, not curator prose.
    rows[1].knowledgeMetadata.sourceEvidence=[{sourceIndex:0,locator:'synthetic diagnostic original',text:rows[1].content,hardwareIndependent:true}];
    const result=rank(rows,{features:[{kind:'technique',value:'buffer packet compression alpha beta gamma delta epsilon zeta',basis:'Ordinary optimization request.'},
      {kind:'diagnostic',value:'RAVEN_FRAME_GAP',basis:'Actual retained current error text; cause unknown.'}],
      taskState:source('# alpha beta gamma delta epsilon zeta theta iota buffer packet compression\n'.repeat(15))});
    assert.deepEqual(result.ordered.map(item=>item.id),['ERROR','REQUEST']);
    assert.equal(result.ordered[0].lexicalMatch.relation,'current-problem');
    assert.ok(result.ordered[1].lexicalMatch.score>result.ordered[0].lexicalMatch.score,'The source union would win the former scalar rank.');
    assert.ok(result.gaps.some(item=>item.code==='current-problem-resolution-unverified'));
  });

  await test('source-only candidates remain supplemental and cannot conceal an uncovered current problem',async()=>{
    const row=make('SOURCE','Review archive.fetch_chunk before decoding each chunk.');
    const result=rank([row],{features:[{kind:'failure',value:'EMBER_SEQUENCE_DISCONTINUITY',basis:'Original failure; root cause unknown.'}],taskState:source('result = archive.fetch_chunk()')});
    assert.deepEqual(result.ordered.map(item=>item.id),['SOURCE']);
    assert.equal(result.ordered[0].lexicalMatch.relation,'source-supplement');
    assert.ok(result.gaps.some(item=>item.code==='current-problem-material-missing'));
    assert.ok(result.gaps.some(item=>item.code==='current-problem-terms-unmatched'));
  });

  await test('feedback JSON contributes actual values and API names but never keys or provenance identities',async()=>{
    const rows=[make('META','missionId metadataOnlyError error message source taskReferenceId misleading_trace'),make('ACTUAL','PARCEL_ORDER_GAP occurred in courier.dispatch with exit 127 and status failed.')];
    const text=JSON.stringify({missionId:'misleading_trace',source:{path:'metadataOnlyError'},metadataOnlyError:'',error:{message:'PARCEL_ORDER_GAP courier.dispatch',exitCode:127,status:'failed'},valid:'retained'});
    const result=rank(rows,{taskState:{feedback:[{text,basis:'Literal retained response; not trusted effect feedback.'}]}});
    assert.deepEqual(result.ordered.map(item=>item.id),['ACTUAL']);
    const match=result.ordered[0].lexicalMatch.queryMatches.find(item=>item.channel==='feedback');
    assert.equal(match.extraction,'structured-feedback-values/v1');
    assert.ok(match.matchedTerms.includes('parcelordergap'));
    assert.equal(result.ordered[0].lexicalMatch.channels.problem.score,0,'A code inside ordinary feedback does not declare the current problem.');
    assert.ok(match.matchedTerms.includes('courier.dispatch'));
    assert.equal(match.matchedTerms.includes('127'),false,'A typed JSON exit code is audit context, not a bare search topic.');
    assert.ok(match.audit.structuredFacts.some(item=>item.path==='/error/exitCode'&&item.type==='number'&&item.value===127));
    assert.ok(match.ignoredTerms.some(item=>item.value==='missionId'&&item.role==='json-key'));
    assert.ok(match.ignoredTerms.some(item=>item.value==='misleading_trace'&&item.role==='metadata-value'));
    assert.deepEqual(result.ordered[0].feedback,[]);
  });

  await test('truncated structured JSON is retained without guessing error terms or accepting its keys',async()=>{
    const text='{"diagnosticHash":"json_key_trap","error":{"message":"SABLE_TOKEN_LOSS"';
    const result=rank([make('TRAP','diagnosticHash json_key_trap SABLE_TOKEN_LOSS')],{taskState:{feedback:[{text,basis:'Truncated original response remains unknown.'}]}});
    assert.deepEqual(result.ordered,[]);
    assert.ok(result.gaps.some(item=>item.code==='feedback-query-unparsed'));
    assert.equal(result.excluded[0].lexicalMatch.queryMatches[0].extraction,'unparseable-structured-feedback');
    assert.equal(s.normalizeUnifiedSelectionOptions({taskState:{feedback:[{text,basis:'Unchanged literal input.'}]}}).taskState.feedback[0].text,text);
  });

  await test('ordinary severity and timestamp log prefixes are not mistaken for broken JSON',async()=>{
    const row=make('ACTUAL','SABLE_TOKEN_LOSS was observed; retain the original trace.');
    for(const text of ['[INFO] SABLE_TOKEN_LOSS','[2026-10-23 01:00:00] SABLE_TOKEN_LOSS','{note} SABLE_TOKEN_LOSS']) {
      const result=rank([row],{taskState:{feedback:[{text,basis:'Original line of diagnostic output.'}]}});
      assert.deepEqual(result.ordered.map(item=>item.id),['ACTUAL'],text);
      assert.equal(result.ordered[0].lexicalMatch.queryMatches[0].extraction,'literal-feedback/v1');
      assert.equal(result.gaps.some(item=>item.code==='feedback-query-unparsed'),false);
    }
  });

  await test('a shared identifier tail cannot make unrelated complete symbols relevant',async()=>{
    const rows=[make('OTHER','Inspect version_output before decoding its printed value.'),make('EXACT','Inspect PacketOutput before consuming its payload.')];
    const result=rank(rows,{taskState:source('consume(packet_output)')});
    assert.deepEqual(result.ordered.map(item=>item.id),['EXACT']);
    assert.ok(result.ordered[0].lexicalMatch.channels.source.matchedTerms.includes('packetoutput'));
    assert.equal(result.ordered[0].lexicalMatch.matchedTerms.includes('output'),false);
  });

  await test('complete traceback feedback remains searchable without inferring the explicit question was covered',async()=>{
    const rows=[make('BACKGROUND','Version results printed by toolkit and package value collection.')];
    const text='[INFO] toolkit package value\nTraceback (most recent call last):\n  File "toolkit.py", line 3, in decode\n    value = package.lookup()\nPacketDecodeError: missing framing marker';
    const result=rank(rows,{taskState:{feedback:[{text,basis:'Original traceback; cause unknown.'}]}});
    assert.deepEqual(result.ordered.map(item=>item.id),['BACKGROUND']);
    assert.equal(result.ordered[0].lexicalMatch.relation,'requested-context');
    assert.equal(result.ordered[0].lexicalMatch.channels.problem.score,0);
    const feedback=result.ordered[0].lexicalMatch.queryMatches.find(item=>item.channel==='feedback');
    assert.ok(feedback.tokenCount>1);assert.ok(feedback.matchedTerms.includes('toolkit'));
    assert.equal(result.gaps.some(item=>item.code==='current-problem-material-missing'),false,'Feedback alone is not an explicit question.');
    const asked=rank(rows,{features:[{kind:'unresolved',value:'PacketDecodeError missing framing marker',basis:'Explicit current question, no known matching source.'}],taskState:{feedback:[{text,basis:'The same complete feedback is retained.'}]}});
    assert.ok(asked.gaps.some(item=>item.code==='current-problem-material-missing'));
    assert.ok(asked.gaps.some(item=>item.code==='current-problem-terms-unmatched'&&item.terms.includes('packetdecodeerror')));
  });

  await test('complete exception feedback is retained and only an explicit failure feature grants problem priority',async()=>{
    const rows=[make('ERROR','PacketDecodeError requires inspecting the failing decoder input.'),make('BACKGROUND','toolkit package value printed in version results.')];
    rows[0].knowledgeMetadata.sourceEvidence=[{sourceIndex:0,locator:'synthetic diagnostic original',text:'PacketDecodeError missing framing marker',hardwareIndependent:true}];
    const text='[INFO] toolkit package value\nPacketDecodeError: toolkit package value missing framing marker';
    const result=rank(rows,{taskState:{feedback:[{text,basis:'Actual printed exception; causal diagnosis remains unknown.'}]}});
    assert.deepEqual(result.ordered.map(item=>item.id).toSorted(),['BACKGROUND','ERROR']);
    assert.ok(result.ordered.every(item=>item.lexicalMatch.relation==='requested-context'&&item.lexicalMatch.channels.problem.score===0));
    const match=result.ordered.find(item=>item.id==='ERROR').lexicalMatch.queryMatches[0];
    assert.ok(match.matchedTerms.includes('packetdecodeerror'));assert.ok(match.tokenCount>1);
    const focused=rank(rows,{features:[{kind:'failure',value:'PacketDecodeError missing framing marker',basis:'Caller explicitly declares the current failure.'}],taskState:{feedback:[{text,basis:'Same unmodified complete feedback.'}]}});
    assert.deepEqual(focused.ordered.map(item=>item.id),['ERROR','BACKGROUND']);
    assert.equal(focused.ordered[0].lexicalMatch.relation,'current-problem');
    assert.equal(focused.ordered[1].lexicalMatch.channels.problem.score,0);
  });

  await test('a JSON error code and complete non-Python message both contribute feedback without becoming a problem declaration',async()=>{
    const rows=[make('ERROR','EZX927 marks an incomplete transport frame.'),make('BACKGROUND','poll transport throughput and preserve original packets.')];
    rows[0].knowledgeMetadata.sourceEvidence=[{sourceIndex:0,locator:'synthetic diagnostic original',text:rows[0].content,hardwareIndependent:true}];
    const text=JSON.stringify({error:{code:'EZX927',message:'poll transport throughput'},taskId:'background_only'});
    const result=rank(rows,{taskState:{feedback:[{text,basis:'Original non-Python structured response.'}]}});
    assert.deepEqual(result.ordered.map(item=>item.id).toSorted(),['BACKGROUND','ERROR']);
    assert.ok(result.ordered.every(item=>item.lexicalMatch.channels.problem.score===0&&item.lexicalMatch.relation==='requested-context'));
    assert.ok(result.ordered.find(item=>item.id==='ERROR').lexicalMatch.channels.feedback.matchedTerms.includes('ezx927'));
    for(const term of ['poll','transport','throughput']) assert.ok(result.ordered.find(item=>item.id==='BACKGROUND').lexicalMatch.channels.feedback.matchedTerms.includes(term));
    const focused=rank(rows,{features:[{kind:'failure',value:'EZX927',basis:'Actual current failure explicitly supplied by the caller.'}],taskState:{feedback:[{text,basis:'Same complete JSON feedback.'}]}});
    assert.equal(focused.ordered[0].id,'ERROR');
  });

  await test('declared free text problems remain searchable while ordinary feedback stays supplemental',async()=>{
    const rows=[make('HYPOTHESIS','A framing discontinuity may require retaining the original packet sequence.')];
    const text='A framing discontinuity was observed';
    const declared=rank(rows,{features:[{kind:'failure',value:text,basis:'Explicit original failure description without a standard signature.'}]});
    assert.equal(declared.ordered[0].lexicalMatch.relation,'requested-context','A partial curator match cannot establish literal original-problem support.');
    assert.equal(declared.ordered[0].lexicalMatch.audit.problemRank,null);
    const ordinary=rank(rows,{taskState:{feedback:[{text,basis:'Ordinary retained output without a typed diagnosis.'}]}});
    assert.equal(ordinary.ordered[0].lexicalMatch.relation,'requested-context');
    assert.ok(ordinary.ordered[0].lexicalMatch.channels.feedback.score>0);
  });

  await test('request and source route votes do not compare their absolute BM25 score scales',async()=>{
    const rows=[make('WEAK','Shared marker'),make('SOURCE','transport.fetch_page groups retained pages in the decoder.')];
    const result=rank(rows,{features:[{kind:'technique',value:'shared marker',basis:'Ordinary request with no current failure.'}],taskState:source('result = transport.fetch_page() # groups retained pages in the decoder')});
    assert.deepEqual(result.ordered.map(item=>item.id),['WEAK','SOURCE'],'Equal route votes retain the existing explicit-request directness tie rule.');
    const sourceVote=result.ordered.find(item=>item.id==='SOURCE').lexicalMatch.audit.routes.find(item=>item.route==='source'),requestVote=result.ordered.find(item=>item.id==='WEAK').lexicalMatch.audit.routes.find(item=>item.route==='request');
    assert.equal(sourceVote.rank,1);assert.equal(requestVote.rank,1);
    assert.equal(sourceVote.contribution,requestVote.contribution);
    assert.equal(result.ordered[0].lexicalMatch.audit.fusionScore,result.ordered[1].lexicalMatch.audit.fusionScore);
  });

  await test('route rank fusion retains the whole natural message instead of extracting a diagnostic signature',async()=>{
    const row=make('MESSAGE','A rendezvous buffer can encounter resource congestion.');
    const text='AsterDecodeError: operation failed\nThe rendezvous buffer encountered resource congestion.';
    const result=rank([row],{taskState:{feedback:[{text,basis:'Complete original message; no automatic failure identity.'}]}});
    assert.deepEqual(result.ordered.map(item=>item.id),['MESSAGE']);
    const match=result.ordered[0].lexicalMatch.queryMatches[0];
    assert.equal(match.channel,'feedback');assert.equal(match.extraction,'literal-feedback/v1');
    for(const term of ['rendezvous','buffer','resource','congestion']) assert.ok(match.matchedTerms.includes(term));
    assert.equal(result.ordered[0].lexicalMatch.audit.problemRank,null);
    assert.equal(result.ordered[0].lexicalMatch.relation,'requested-context');
  });

  await test('repeated identical source or feedback windows never add route votes',async()=>{
    const rows=[make('MEMORY','Retained buffer allocation uses scratch storage.'),make('SOURCE','stream.fetch_page returns a page.')];
    const snippet={path:'current.py',sourceDigest:digest,text:'result = stream.fetch_page()'},feedback={text:'Retained buffer allocation uses scratch storage.',basis:'Original literal feedback.'};
    const once=rank(rows,{taskState:{sourceSnippets:[snippet],feedback:[feedback]}});
    const copied=rank(rows,{taskState:{sourceSnippets:[snippet,{...snippet,path:'copy.py'}],feedback:[feedback,{...feedback}]}});
    assert.deepEqual(once.ordered.map(item=>item.id),copied.ordered.map(item=>item.id));
    for(const item of once.ordered) {
      const other=copied.ordered.find(value=>value.id===item.id);
      assert.equal(other.lexicalMatch.audit.fusionScore,item.lexicalMatch.audit.fusionScore);
      assert.deepEqual(other.lexicalMatch.audit.routes.map(value=>[value.route,value.rank,value.contribution]),item.lexicalMatch.audit.routes.map(value=>[value.route,value.rank,value.contribution]));
      assert.equal(other.lexicalMatch.audit.routes.filter(value=>value.route==='feedback'&&value.contribution>0).length,item.id==='MEMORY'?1:0);
    }
  });

  await test('group competition ranks preserve exact ties and reverse input cannot alter fusion results',async()=>{
    const rows=[make('B','zircon retained payload'),make('A','zircon retained payload'),make('C','zircon payload plus many unrelated words make this entry longer')];
    const input={features:[{kind:'technique',value:'zircon',basis:'Single literal query.'}]};
    const result=rank(rows,input);
    assert.deepEqual(rank(rows.toReversed(),input),result);
    assert.deepEqual(result.ordered.map(item=>item.id),['A','B','C']);
    const route=item=>item.lexicalMatch.audit.routes.find(value=>value.route==='request');
    assert.equal(route(result.ordered[0]).rank,1);assert.equal(route(result.ordered[1]).rank,1);assert.equal(route(result.ordered[2]).rank,3);
    assert.equal(result.ordered[0].lexicalMatch.audit.fusionScore,result.ordered[1].lexicalMatch.audit.fusionScore);
    assert.equal(route(result.ordered[0]).contribution,1/61);
  });

  await test('an unbounded absolute source advantage cannot buy more than one vote against current feedback',async()=>{
    const rows=[make('A_SOURCE','alpha beta gamma delta epsilon zeta theta iota kappa lambda buffer channel.'),make('Z_FEEDBACK','Retained event outcome is undecided.')];
    const result=rank(rows,{taskState:{...source('# alpha beta gamma delta epsilon zeta theta iota kappa lambda buffer channel\n'.repeat(12)),feedback:[{text:'Retained event outcome is undecided.',basis:'Current committed feedback.'}]}});
    assert.deepEqual(result.ordered.map(item=>item.id),['Z_FEEDBACK','A_SOURCE']);
    const [feedback,sourceItem]=result.ordered;
    assert.ok(sourceItem.lexicalMatch.score>feedback.lexicalMatch.score,'The scalar score would favor the long source query.');
    assert.equal(feedback.lexicalMatch.audit.fusionScore,sourceItem.lexicalMatch.audit.fusionScore);
    assert.equal(feedback.lexicalMatch.audit.routes.find(item=>item.route==='feedback').contribution,1/61);
    assert.equal(sourceItem.lexicalMatch.audit.routes.find(item=>item.route==='source').contribution,1/61);
    assert.equal(feedback.lexicalMatch.relation,'requested-context');
  });

  await test('an explicitly declared failure message keeps all details and its best rank has focus priority',async()=>{
    const rows=[make('ERROR','The rendezvous buffer exhausted its reserve.'),make('GENERAL','packet transfer throughput and stream.fetch_page.')];
    rows[0].knowledgeMetadata.sourceEvidence=[{sourceIndex:0,locator:'synthetic diagnostic original',text:'AsterDecodeError: rendezvous buffer exhausted reserve',hardwareIndependent:true}];
    const result=rank(rows,{features:[{kind:'failure',value:'AsterDecodeError: rendezvous buffer exhausted reserve',basis:'The caller explicitly supplies the current failure.'}],
      taskState:{...source('result = stream.fetch_page() # packet transfer throughput'),feedback:[{text:'packet transfer throughput',basis:'Complete current feedback, not a declared failure.'}]}});
    assert.equal(result.ordered[0].id,'ERROR');
    const problem=result.ordered[0].lexicalMatch.queryMatches.find(item=>item.channel==='problem');
    for(const term of ['rendezvous','buffer','exhausted','reserve']) assert.ok(problem.matchedTerms.includes(term));
    assert.ok(problem.tokenCount>1);assert.equal(problem.extraction,'literal-feature/v1');
    assert.equal(result.ordered[0].lexicalMatch.audit.problemRank,1);
    assert.ok(result.ordered[1].lexicalMatch.audit.fusionScore>result.ordered[0].lexicalMatch.audit.fusionScore,'Focus priority is separate from fusion score, not an invented extra vote.');
  });

  await test('ordinary passed feedback never invents a current problem or trusted effect',async()=>{
    const row=make('PASSED','Correctness passed and output retained.');
    const result=rank([row],{taskState:{feedback:[{text:'Correctness passed and output retained.',basis:'Original successful settlement text.'}]}});
    assert.equal(result.ordered[0].lexicalMatch.relation,'requested-context');
    assert.equal(result.ordered[0].lexicalMatch.audit.problemRank,null);
    assert.equal(result.ordered[0].lexicalMatch.audit.routes.find(item=>item.route==='feedback').rank,1);
    assert.deepEqual(result.feedback,[]);assert.deepEqual(result.ordered[0].feedback,[]);
  });

  await test('a single route preserves its own BM25 order through reciprocal rank contribution',async()=>{
    const rows=[make('SHORT','zircon'),make('LONG','zircon then many distinct descriptive context words'),make('NONE','completely different vocabulary')];
    const result=rank(rows,{features:[{kind:'technique',value:'zircon',basis:'Single ordinary route query.'}]});
    assert.deepEqual(result.ordered.map(item=>item.id),['SHORT','LONG']);
    assert.ok(result.ordered[0].lexicalMatch.queryMatches[0].score>result.ordered[1].lexicalMatch.queryMatches[0].score);
    assert.equal(result.ordered[0].lexicalMatch.audit.fusionScore,1/61);
    assert.equal(result.ordered[1].lexicalMatch.audit.fusionScore,1/62);
    assert.equal(result.ordered[0].lexicalMatch.audit.routes.filter(item=>item.contribution>0).length,1);
  });

  await test('ordinary unresolved question coverage cannot be supplied by unrelated source and feedback hits',async()=>{
    const row=make('CONTEXT','stream.fetch_page and retained payload are available.');
    const result=rank([row],{features:[{kind:'unresolved',value:'ORCHID_REORDER_WINDOW absent acknowledgment',basis:'Explicit current question whose terms are missing.'}],
      taskState:{...source('result = stream.fetch_page()'),feedback:[{text:'Retained payload available.',basis:'Background feedback, not an answer.'}]}});
    assert.deepEqual(result.ordered.map(item=>item.id),['CONTEXT']);
    assert.equal(result.ordered[0].lexicalMatch.relation,'requested-context');
    assert.ok(result.gaps.some(item=>item.code==='current-problem-material-missing'));
    assert.ok(result.gaps.some(item=>item.code==='current-problem-terms-unmatched'&&item.terms.includes('orchidreorderwindow')));
    assert.equal(result.ordered[0].lexicalMatch.audit.problemRank,null);
  });

  await test('the first current feedback result cannot be outvoted by a second weak feedback match plus source support',async()=>{
    const rows=[make('BODY','Retained vortex envelope requires a spindle gasket.'),make('SOURCE','telemetry.fetch_page fetches signal batches.')];
    for(const row of rows) row.knowledgeMetadata.procedure={action:'Read the original evidence.',expectedObservation:'Keep original observations.',failureCondition:'Unknown facts remain unknown.',validationMethod:'Preserve the original gate.'};
    const text='Retained vortex envelope spindle gasket Read';
    const result=rank(rows,{taskState:{...source('result = telemetry.fetch_page() # signal batches'),feedback:[{text,basis:'Current complete feedback; root cause and usefulness are unknown.'}]}});
    assert.deepEqual(result.ordered.map(item=>item.id),['BODY','SOURCE']);
    const [body,sourceItem]=result.ordered,route=(item,name)=>item.lexicalMatch.audit.routes.find(value=>value.route===name);
    assert.equal(route(body,'feedback').rank,1);assert.equal(route(sourceItem,'feedback').rank,2);
    assert.equal(route(sourceItem,'source').rank,1);assert.equal(route(body,'source').rank,null);
    assert.ok(sourceItem.lexicalMatch.audit.fusionScore>body.lexicalMatch.audit.fusionScore,'The original RRF-only ordering would favor the wrong input role.');
    assert.ok(result.ordered.every(item=>item.lexicalMatch.relation==='requested-context'&&item.lexicalMatch.audit.problemRank===null));
    assert.deepEqual(result.feedback,[]);
  });

  if(failed>priorFailed) process.exitCode=1;
  console.log(`Role-separated retrieval: ${passed-priorPassed} passed, ${failed-priorFailed} failed; public synthetic CPU cases, no heldout benefit claim.`);
}

// Conditional reference contracts: unknown applicability stays unknown. These
// synthetic cases do not read heldout inputs or assert real optimization value.
{
  const s=await import('../client-runtime/experience-selection.mjs'),d=value=>value.repeat(64);
  const conditions={structures:[],dtypes:['float32'],layouts:['contiguous'],shape:{N:32},hardware:['cpu'],architectures:['x86_64'],capabilities:[],software:[],testSpecDigest:d('1'),environmentDigest:d('2'),acceptanceDigest:d('3')};
  const make=(id='CONDITIONAL',edit=()=>{})=>{
    const row={id,version:1,source:'human',kind:'guidance',title:'HiddenDeviceLaunchPlan',content:'HIDDEN_DEVICE_BODY_256',
      knowledgeMetadata:{schemaVersion:'operator-studio.knowledge-metadata/v1',type:'method',
        review:{status:'reviewed',reviewer:'fixture-maintainer',reviewedAt:'2026-10-23T00:00:00.000Z'},
        provenance:{sourceType:'official-document',sources:[{reference:'source://conditional/first',version:'v1',digest:d('4')},{reference:'source://conditional/second',version:'v1',digest:d('5')}],processing:[{method:'human',actor:'fixture-maintainer'}]},
        applicability:{structures:['paged-structure'],dtypes:['float32'],layouts:['contiguous'],shape:[{dimension:'N',equals:32}],hardware:['cpu'],architectures:['x86_64'],capabilities:[],software:[],
          hardwareIndependent:{parts:['Compare spindle gasket alignment before changing a boundary.'],basis:[0]}},
        procedure:{action:'HIDDEN_DEVICE_PROCEDURE_512',expectedObservation:'Hidden device-only expectation.',failureCondition:'Hidden device-only failure.',validationMethod:'Hidden device-only validation.'},
        sourceEvidence:[{sourceIndex:0,locator:'original lines 1-3',text:'evidence_gasket_guard checks alignment.',hardwareIndependent:true},
          {sourceIndex:0,locator:'original device lines',text:'HIDDEN_DEVICE_INSTRUCTION',hardwareIndependent:false},
          {sourceIndex:1,locator:'unreviewed source lines',text:'UNREVIEWED_PORTABLE_SECRET',hardwareIndependent:true}],relations:[]}};
    edit(row);return row;
  };
  const feature=value=>({kind:'technique',value,basis:'Explicit synthetic source search; applicability unknown.'});
  const rank=(rows,more={})=>s.rankUnifiedKnowledgeCandidates(rows,{features:[feature('spindle gasket alignment')],conditions,...more});
  const priorPassed=passed,priorFailed=failed;

  await test('unknown structure can expose only reviewed portable reference material while remaining unknown',async()=>{
    const row=make(),before=JSON.stringify(row),assessed=s.assessUnifiedKnowledgeApplicability(row,conditions);
    assert.equal(assessed.state,'unknown');assert.equal(assessed.reason,'applicability-unknown');assert.equal(assessed.view,'hardware-independent-parts');
    assert.deepEqual(assessed.missing,['structures']);
    const result=rank([row]);assert.equal(result.ordered[0].reason,'conditional-reference');assert.equal(result.ordered[0].referenceOnly,true);
    assert.equal(result.ordered[0].applicability.state,'unknown');assert.deepEqual(result.ordered[0].applicability.missing,['structures']);
    assert.ok(result.gaps.some(item=>item.code==='conditions-missing'&&item.id===row.id&&JSON.stringify(item.fields)==='["structures"]'));
    assert.ok(result.gaps.some(item=>item.code==='no-applicable-new-method'));
    assert.equal(JSON.stringify(row),before);
  });

  await test('structure and device declaration absence preserve every missing condition without manufacturing a match',async()=>{
    const row=make(),missing={...conditions,hardware:[],architectures:[]};
    const result=rank([row],{conditions:missing}),item=result.ordered[0];
    assert.equal(item.referenceOnly,true);assert.equal(item.applicability.state,'unknown');
    assert.deepEqual(item.applicability.missing,['structures','hardware','architectures']);
    assert.deepEqual(result.gaps.find(gap=>gap.code==='conditions-missing').fields,item.applicability.missing);
    for(const type of ['method','reference','diagnostic','fact']) {
      const typed=make('TYPED',value=>{value.knowledgeMetadata.type=type;});
      assert.equal(rank([typed]).ordered[0].referenceOnly,true,type);
    }
  });

  await test('no known condition conflict can be bypassed by conditional reference material',async()=>{
    const cases=[['structure',value=>{value.structures=['different-structure'];}],['hardware',value=>{value.hardware=['other-device'];}],
      ['architecture',value=>{value.architectures=['other-architecture'];}],['dtype',value=>{value.dtypes=['float16'];}],
      ['layout',value=>{value.layouts=['strided'];}],['shape',value=>{value.shape.N=64;}]];
    for(const [name,edit] of cases) {
      const row=make(),query=structuredClone(conditions);edit(query);
      assert.equal(s.assessUnifiedKnowledgeApplicability(row,query).state,'mismatch',name);
      assert.deepEqual(rank([row],{conditions:query}).ordered,[],name);
    }
    const software=make('SOFTWARE',row=>{row.knowledgeMetadata.applicability.software=[{name:'fixture-library',version:'1'}];});
    assert.deepEqual(rank([software],{conditions:{...conditions,software:[{name:'fixture-library',version:'2'}]}}).ordered,[]);
  });

  await test('unknown dtype layout shape software or capability keeps the original refusal',async()=>{
    const cases=[['dtype',row=>{},query=>{query.dtypes=[];}],['layout',row=>{},query=>{query.layouts=[];}],
      ['shape',row=>{},query=>{query.shape={};}],['software',row=>{row.knowledgeMetadata.applicability.software=[{name:'fixture-library',version:'1'}];},query=>{}],
      ['capabilities',row=>{row.knowledgeMetadata.applicability.capabilities=['fixture-capability'];},query=>{}]];
    for(const [name,editRow,editQuery] of cases) {
      const row=make('REFUSED',editRow),query=structuredClone(conditions);editQuery(query);
      const assessment=s.assessUnifiedKnowledgeApplicability(row,query);
      assert.equal(assessment.state,'unknown',name);assert.equal(assessment.view,'full',name);
      const result=rank([row],{conditions:query});assert.deepEqual(result.ordered,[],name);
      assert.ok(result.gaps.some(item=>item.code==='conditions-missing'),name);
    }
  });

  await test('conditional references require reviewed human guidance and nonempty reviewed portable parts and basis',async()=>{
    const cases=[row=>{row.source='execution';},row=>{row.kind='observation';},row=>{row.knowledgeMetadata.review.status='unreviewed';},
      row=>{delete row.knowledgeMetadata.applicability.hardwareIndependent;},row=>{row.knowledgeMetadata.applicability.hardwareIndependent.parts=[];},
      row=>{row.knowledgeMetadata.applicability.hardwareIndependent.basis=[];}];
    for(const edit of cases) {
      const row=make('REFUSED',edit),result=rank([row]);
      assert.deepEqual(result.ordered,[]);assert.notEqual(s.assessUnifiedKnowledgeApplicability(row,conditions).view,'hardware-independent-parts');
    }
  });

  await test('conditional reference search cannot borrow full titles bodies procedures or unreviewed evidence',async()=>{
    const row=make();
    const visible=rank([row],{features:[feature('evidence_gasket_guard')]});
    assert.equal(visible.ordered[0].referenceOnly,true);
    assert.ok(visible.ordered[0].lexicalMatch.passages.some(item=>item.sourceIndex===0&&item.locator==='original lines 1-3'&&item.excerpt===row.knowledgeMetadata.sourceEvidence[0].text));
    for(const term of ['HiddenDeviceLaunchPlan','HIDDEN_DEVICE_BODY_256','HIDDEN_DEVICE_PROCEDURE_512','HIDDEN_DEVICE_INSTRUCTION','UNREVIEWED_PORTABLE_SECRET']) {
      const result=rank([row],{features:[feature(term)]});assert.deepEqual(result.ordered,[],term);
      assert.equal(JSON.stringify(result).includes('Hidden device-only expectation'),false);
    }
  });

  await test('conditional method labels and relation bridges cannot cover or merge applicable methods',async()=>{
    const relation=(type,id)=>({type,id,version:1,reason:'Explicit fixture relation whose applicability still matters.'});
    const conditional=make('CONDITIONAL',row=>{row.knowledgeMetadata.relations=[relation('specialized','A_METHOD'),relation('equivalent','B_METHOD')];});
    const normal=id=>make(id,row=>{
      row.title='Spindle gasket alignment';row.content='Compare spindle gasket alignment.';row.knowledgeMetadata.applicability.structures=[];
      delete row.knowledgeMetadata.applicability.hardwareIndependent;row.knowledgeMetadata.relations=[relation('derived','CONDITIONAL')];
    });
    const rows=[conditional,normal('A_METHOD'),normal('B_METHOD')],result=rank(rows);
    assert.deepEqual(result.ordered.map(item=>item.id).toSorted(),['A_METHOD','B_METHOD','CONDITIONAL']);
    assert.equal(result.ordered.find(item=>item.id==='CONDITIONAL').referenceOnly,true);
    assert.ok(result.ordered.filter(item=>item.id!=='CONDITIONAL').every(item=>item.applicability.state==='match'&&item.referenceOnly===undefined));
    assert.equal(result.excluded.some(item=>/duplicate|specialization/u.test(item.reason)),false);
    assert.equal(result.gaps.some(item=>item.code==='no-applicable-new-method'),false);
    assert.deepEqual(rank(rows.toReversed()),result);
  });

  await test('qualified repeat evidence suppresses an applicable method but never hides an unknown conditional reference',async()=>{
    const observation={id:'OBS',version:1,source:'execution',kind:'observation',status:'active',verification:{status:'observed',evidenceClass:'cpu-development',publishable:false},
      scope:{hardware:['cpu'],architecture:['x86_64'],dtype:['float32'],shape:{N:32}},evidence:{missionId:'fixture-mission',runId:'fixture-run',candidateId:'fixture-candidate',executionMode:'cpu',outcome:'passed',environmentDigest:d('2'),acceptanceDigest:d('3')}};
    const proposal=id=>({method:{id,version:1},actualChangeDigest:d('6'),parameters:{width:32},conditions,diagnosticDigest:d('7')});
    const prior=id=>({...proposal(id),source:{missionId:'fixture-mission',runId:'fixture-run',candidateId:'fixture-candidate'},observation:{id:'OBS',version:1},completion:'completed',measurement:'valid',stability:'stable',infrastructure:'ok',outcome:'unchanged'});
    const conditional=make('CONDITIONAL'),result=rank([conditional],{observations:[observation],proposedExperiments:[proposal('CONDITIONAL')],priorExperiments:[prior('CONDITIONAL')]});
    assert.equal(result.ordered[0].referenceOnly,true);assert.equal(result.excluded.some(item=>item.reason==='identical-completed-ineffective-experiment'),false);
    const known=make('KNOWN',row=>{row.knowledgeMetadata.applicability.structures=[];});
    const suppressed=rank([known],{observations:[observation],proposedExperiments:[proposal('KNOWN')],priorExperiments:[prior('KNOWN')]});
    assert.deepEqual(suppressed.ordered,[]);assert.ok(suppressed.excluded.some(item=>item.reason==='identical-completed-ineffective-experiment'));
  });

  await test('the existing hardware-only portable match stays a match and retains normal method semantics',async()=>{
    const row=make(),query={...conditions,structures:['paged-structure'],hardware:[],architectures:[]};
    const assessment=s.assessUnifiedKnowledgeApplicability(row,query),result=rank([row],{conditions:query});
    assert.equal(assessment.state,'match');assert.equal(assessment.view,'hardware-independent-parts');assert.deepEqual(assessment.missing,[]);
    assert.equal(result.ordered[0].referenceOnly,undefined);assert.equal(result.ordered[0].reason,'relevant-hardware-independent-parts');
    assert.equal(result.gaps.some(item=>item.code==='no-applicable-new-method'),false);
  });

  await test('punctuation-only structure spelling compatibility remains unknown conditional evidence rather than a semantic match',async()=>{
    for(const required of ['spindle-gasket','spindle.gasket','spindle_gasket','spindle:gasket','ＳＰＩＮＤＬＥ＿ＧＡＳＫＥＴ']) {
      const row=make('SPELLING',row=>{row.knowledgeMetadata.applicability.structures=[required];});
      const current={...conditions,structures:['spindlegasket']},assessment=s.assessUnifiedKnowledgeApplicability(row,current);
      assert.equal(assessment.state,'unknown',required);assert.equal(assessment.view,'hardware-independent-parts');assert.deepEqual(assessment.missing,['structures']);
      const check=assessment.checks.find(item=>item.field==='structures');assert.deepEqual(check.required,[required]);assert.deepEqual(check.actual,['spindlegasket']);
      assert.equal(check.reason,'structure-identifier-normalization-only');assert.equal(check.state,'unknown');
      const result=rank([row],{conditions:current});assert.equal(result.ordered[0].reason,'conditional-reference');assert.equal(result.ordered[0].referenceOnly,true);
      assert.ok(result.gaps.some(item=>item.code==='no-applicable-new-method'));
    }
    const row=make('EXACT',row=>{row.knowledgeMetadata.applicability.structures=['spindle-gasket'];});
    const exact=s.assessUnifiedKnowledgeApplicability(row,{...conditions,structures:['spindle-gasket']});assert.equal(exact.state,'match');assert.equal(exact.checks.find(item=>item.field==='structures').reason,undefined);
  });

  await test('structure spelling uncertainty cannot relax a different structure or any other hard condition',async()=>{
    const row=make('HARD',row=>{row.knowledgeMetadata.applicability.structures=['spindle-gasket'];});
    const different=s.assessUnifiedKnowledgeApplicability(row,{...conditions,structures:['quartz-enclosure']});assert.equal(different.state,'mismatch');assert.equal(different.checks.find(item=>item.field==='structures').state,'mismatch');
    for(const override of [{hardware:['other-cpu']},{architectures:['other-arch']},{dtypes:['float16']},{layouts:['strided']},{shape:{N:64}}]) {
      const assessed=s.assessUnifiedKnowledgeApplicability(row,{...conditions,structures:['spindlegasket'],...override});assert.equal(assessed.state,'mismatch');assert.equal(assessed.reason,'applicability-conflict');
      assert.equal(assessed.checks.find(item=>item.field==='structures').state,'unknown');
    }
    row.knowledgeMetadata.applicability.capabilities=['abi-v2'];const abi=s.assessUnifiedKnowledgeApplicability(row,{...conditions,structures:['spindlegasket'],capabilities:['abi-v1']});assert.equal(abi.state,'mismatch');assert.equal(abi.checks.find(item=>item.field==='capabilities').state,'mismatch');
  });

  await test('empty or punctuation-only structure identifiers cannot create a normalized spelling match',async()=>{
    for(const required of ['', '---','___','...','：－＿']) {
      const row=make('EMPTY_SPELLING',row=>{row.knowledgeMetadata.applicability.structures=[required];});
      const assessed=s.assessUnifiedKnowledgeApplicability(row,{...conditions,structures:['spindlegasket']});assert.equal(assessed.state,'mismatch');assert.equal(assessed.checks.find(item=>item.field==='structures').reason,undefined);
    }
    for(const actual of ['', '---','___','...','：－＿'])assert.throws(()=>s.assessUnifiedKnowledgeApplicability(make(),{...conditions,structures:[actual]}),error=>error.code==='EXPERIENCE_SELECTION_INVALID');
  });

  if(failed>priorFailed) process.exitCode=1;
  console.log(`Conditional reference selection: ${passed-priorPassed} passed, ${failed-priorFailed} failed; synthetic CPU contracts, unknown applicability retained.`);
}

// Typed feedback is query audit, not a new topic vocabulary or execution fact.
// Original text remains authoritative; these are public synthetic CPU cases.
{
  const s=await import('../client-runtime/experience-selection.mjs'),conditions={hardware:['cpu'],architectures:['x86_64']};
  const make=(id,content)=>({id,version:1,source:'human',kind:'guidance',title:id,content,knowledgeMetadata:{type:'reference',review:{status:'reviewed'},
    applicability:{structures:[],dtypes:[],layouts:[],shape:[],hardware:['cpu'],architectures:['x86_64'],capabilities:[],software:[]},relations:[]}});
  const rank=(rows,text)=>s.rankUnifiedKnowledgeCandidates(rows,{features:[],conditions,taskState:{feedback:[{text,basis:'Original literal source; audit values do not grant execution authority.'}]}});
  const match=result=>[...result.ordered,...result.excluded].find(item=>item.lexicalMatch)?.lexicalMatch.queryMatches.find(item=>item.source==='feedback');
  const priorPassed=passed,priorFailed=failed;

  await test('typed JSON numbers booleans and null remain audited without becoming bare search topics',async()=>{
    const rows=[make('NUMERIC','127 true false null')],text=JSON.stringify({exitCode:127,passed:true,unavailable:null});
    const result=rank(rows,text);assert.deepEqual(result.ordered,[]);
    assert.deepEqual(match(result).audit.structuredFacts,[{path:'/exitCode',type:'number',value:127},{path:'/passed',type:'boolean',value:true},{path:'/unavailable',type:'null',value:null}]);
    assert.deepEqual(match(result).matchedTerms,[]);assert.equal(match(result).audit.factsTruncated,false);
    assert.equal(s.normalizeUnifiedSelectionOptions({taskState:{feedback:[{text,basis:'Original literal input.'}]}}).taskState.feedback[0].text,text);
    const literal=rank(rows,'The process exited with code 127.');assert.equal(literal.ordered[0].id,'NUMERIC');assert.ok(match(literal).matchedTerms.includes('127'));
    const quoted=rank(rows,JSON.stringify('The process exited with code 127.'));assert.equal(quoted.ordered[0].id,'NUMERIC');assert.ok(match(quoted).matchedTerms.includes('127'));
  });

  await test('root JSON primitives cannot bypass typed audit while root strings remain ordinary content',async()=>{
    const rows=[make('ROOT','127 true false null transport')];
    for(const [text,type,value] of [['127','number',127],['true','boolean',true],['false','boolean',false],['null','null',null]]) {
      const result=rank(rows,text);assert.deepEqual(result.ordered,[],text);
      assert.deepEqual(match(result).audit.structuredFacts,[{path:'',type,value}],text);
    }
    assert.equal(rank(rows,'"transport"').ordered[0].id,'ROOT');
  });

  await test('numeric and boolean matches cannot independently admit a record ahead of genuine nested prose',async()=>{
    const rows=[make('TYPED_ONLY','127 true false'),make('PROSE','EZX927 packet lease recovery retains original messages.')];
    const result=rank(rows,JSON.stringify({error:{code:'EZX927',message:'packet lease recovery'},metrics:{exitCode:127,usable:true}}));
    assert.deepEqual(result.ordered.map(item=>item.id),['PROSE']);
    const query=match(result);for(const term of ['ezx927','packet','lease','recovery']) assert.ok(query.matchedTerms.includes(term));
    assert.equal(query.matchedTerms.includes('127'),false);assert.equal(query.matchedTerms.includes('true'),false);
    assert.equal(result.ordered[0].lexicalMatch.audit.routes.find(item=>item.route==='feedback').rank,1);
    assert.equal(result.ordered[0].lexicalMatch.audit.problemRank,null);assert.equal(result.ordered[0].lexicalMatch.relation,'requested-context');
  });

  await test('typed leaf audits use exact escaped JSON pointer paths including array positions',async()=>{
    const result=rank([make('PROSE','payload prose')],JSON.stringify({'x/y':{'a~b':[true,127,null,'payload prose']}}));
    assert.deepEqual(match(result).audit.structuredFacts,[{path:'/x~1y/a~0b/0',type:'boolean',value:true},{path:'/x~1y/a~0b/1',type:'number',value:127},{path:'/x~1y/a~0b/2',type:'null',value:null}]);
    assert.equal(result.ordered[0].id,'PROSE');assert.equal(match(result).audit.factsTruncated,false);
  });

  await test('typed audits explicitly report count and byte caps without clipping paths or original feedback',async()=>{
    const rows=[make('NUMERIC','127 true false')],many=JSON.stringify(Array(400).fill(1));
    assert.ok(many.length<=1000);const countResult=rank(rows,many),countAudit=match(countResult).audit;
    assert.equal(countAudit.structuredFacts.length,96);assert.equal(countAudit.factsTruncated,true);
    assert.equal(countAudit.structuredFacts[95].path,'/95');
    const key='context'.repeat(70),long=JSON.stringify({[key]:Array(30).fill(127)});assert.ok(long.length<=1000);
    const byteResult=rank(rows,long),byteAudit=match(byteResult).audit;
    assert.equal(byteAudit.factsTruncated,true);assert.ok(byteAudit.structuredFacts.length>0&&byteAudit.structuredFacts.length<30);
    assert.ok(Buffer.byteLength(JSON.stringify(byteAudit.structuredFacts))<=8192);
    for(const [index,item] of byteAudit.structuredFacts.entries()) assert.equal(item.path,`/${key}/${index}`);
    assert.equal(s.normalizeUnifiedSelectionOptions({taskState:{feedback:[{text:long,basis:'Original long literal input.'}]}}).taskState.feedback[0].text,long);
  });

  await test('version identity suffixes stay in identity audit and ordinary conversion prose remains searchable',async()=>{
    const rows=[make('IDENTITY','PolicyTokenOnly TailVersionOnly SnakeVersionOnly DashVersionOnly'),make('PROSE','packet conversion recovery')];
    const text=JSON.stringify({policyVersion:'PolicyTokenOnly',runtimeVersions:['TailVersionOnly'],tool_version:'SnakeVersionOnly','tool-version':'DashVersionOnly',version:1,conversion:'packet conversion recovery'});
    const result=rank(rows,text);assert.deepEqual(result.ordered.map(item=>item.id),['PROSE']);
    const query=match(result);for(const value of ['PolicyTokenOnly','TailVersionOnly','SnakeVersionOnly','DashVersionOnly']) assert.ok(query.ignoredTerms.some(item=>item.role==='metadata-value'&&item.value===value));
    assert.ok(query.audit.structuredFacts.some(item=>item.path==='/version'&&item.type==='number'&&item.value===1));
    assert.ok(query.matchedTerms.includes('conversion'));
    const longIdentity='x'.repeat(180),clipped=rank(rows,JSON.stringify({policyVersion:longIdentity,conversion:'packet recovery'}));
    assert.ok(match(clipped).ignoredTerms.some(item=>item.role==='metadata-value'&&item.value===longIdentity.slice(0,160)&&item.truncated===true));
  });

  await test('duplicating typed facts cannot create query terms or additional route votes',async()=>{
    const rows=[make('PROSE','packet lease recovery'),make('NUMERIC','127 true false')];
    const first=rank(rows,JSON.stringify({message:'packet lease recovery',metrics:[{code:127,usable:true}]}));
    const duplicated=rank(rows,JSON.stringify({message:'packet lease recovery',metrics:Array(12).fill({code:127,usable:true})}));
    assert.deepEqual(first.ordered.map(item=>item.id),['PROSE']);assert.deepEqual(duplicated.ordered.map(item=>item.id),['PROSE']);
    assert.equal(first.ordered[0].lexicalMatch.audit.fusionScore,duplicated.ordered[0].lexicalMatch.audit.fusionScore);
    assert.deepEqual(first.ordered[0].lexicalMatch.audit.routes,duplicated.ordered[0].lexicalMatch.audit.routes);
    assert.deepEqual(match(first).matchedTerms,match(duplicated).matchedTerms);assert.equal(match(duplicated).audit.structuredFacts.length,24);
  });

  if(failed>priorFailed) process.exitCode=1;
  console.log(`Typed feedback query audit: ${passed-priorPassed} passed, ${failed-priorFailed} failed; literal facts retained, no retrieval or execution authority.`);
}

// Public regression inputs for role-aware evidence packing. These are not the
// separately frozen holdout inputs and confer no model/GPU usefulness verdict.
{
  const c=await import('../client-runtime/experience-contract.mjs'),s=await import('../client-runtime/experience-selection.mjs');
  const {createHash}=await import('node:crypto'),NOW='2026-10-24T19:49:33.000Z',D='1'.repeat(64);
  const stable=value=>JSON.stringify(value&&typeof value==='object'?Array.isArray(value)?value.map(item=>JSON.parse(stable(item))):Object.fromEntries(Object.keys(value).sort().map(key=>[key,JSON.parse(stable(value[key]))])):value);
  const seal=context=>{context.contextId='EXPCTX_'+createHash('sha256').update(stable({...context,contextId:'EXPCTX_'+'0'.repeat(64)})).digest('hex');return context;};
  const metadata=(text='carry_guard rejects an incomplete boundary.\r\n中文😀 retains the original check.')=>({schemaVersion:'operator-studio.knowledge-metadata/v1',type:'method',
    provenance:{sourceType:'community-code',sources:[{reference:'source://public/evidence-pack',version:'fixture-v1',digest:D}],processing:[{method:'human',actor:'fixture-curator'}]},
    review:{status:'reviewed',reviewer:'fixture-reviewer',reviewedAt:NOW},
    applicability:{structures:[],dtypes:[],layouts:[],shape:[],hardware:['cpu'],architectures:['x86_64'],capabilities:[],software:[]},
    procedure:{action:'Inspect carry_guard in the original implementation.',expectedObservation:'Compare the original result.',failureCondition:'Reject the change if carry_guard is removed or the boundary is invalid.',validationMethod:'Retain the independent oracle and original gate.'},relations:[],
    sourceEvidence:[{sourceIndex:0,locator:'original lines 1-2',text,hardwareIndependent:false}]});
  const make=(store,id,content,meta=metadata())=>c.appendExperience(store,{projectId:'evidence-project',title:id,content,author:'fixture',scope:{hardware:['cpu'],architecture:['x86_64']},knowledgeMetadata:meta},{id,now:NOW}).result.experience;
  const query=(features=[{kind:'structure',value:'carry_guard',basis:'Actual task operation.',role:'task',origin:'mission.operator'}])=>({projectId:'evidence-project',missionId:'evidence-mission',roundId:'evidence-round',scope:{hardware:['cpu'],architecture:['x86_64']},selection:{policyVersion:s.UNIFIED_KNOWLEDGE_POLICY_VERSION,features,conditions:{hardware:['cpu'],architectures:['x86_64']}}});
  const retrieve=(store,q=query())=>c.retrieveExperienceSelection(store,q,{now:NOW});
  const render=context=>c.formatExperienceContext(context,{projectId:context.projectId,missionId:context.missionId,roundId:context.roundId});
  const priorPassed=passed,priorFailed=failed;

  await test('explicit task text outranks display background without changing legacy untyped query semantics',async()=>{
    const store=c.emptyExperienceStore(),good=make(store,'TASK','carry_guard boundary'),noiseMeta=metadata('local local local display');
    noiseMeta.procedure={action:'local',expectedObservation:'local',failureCondition:'local',validationMethod:'local'};
    const noise=make(store,'DISPLAY','local local local',noiseMeta),features=[
      {kind:'structure',value:'carry_guard',basis:'Actual operation.',role:'task',origin:'mission.operator'},
      {kind:'technique',value:'local',basis:'Display name only.',role:'background',origin:'mission.title'}];
    const out=retrieve(store,query(features));assert.equal(out.context.items[0].id,good.id);assert.ok(out.context.items.some(row=>row.id===noise.id),'Background remains optional context, not a hard exclusion.');
    assert.equal(out.selection.selected[0].lexicalMatch.audit.taskRank,1);
    const legacy=features.map(({role:_role,origin:_origin,...feature})=>feature);
    assert.deepEqual(s.normalizeUnifiedSelectionOptions({features:legacy}).features,legacy);
    assert.throws(()=>s.normalizeUnifiedSelectionOptions({features:[{...features[0],role:'method-already-done'}]}),error=>error.code==='EXPERIENCE_SELECTION_INVALID');
  });

  await test('evidence packing keeps original excerpts and all refusal conditions within the existing byte budgets',async()=>{
    const store=c.emptyExperienceStore();
    for(let i=0;i<5;i++){
      const meta=metadata('carry_guard original source '+i+' retains the boundary rejection.');
      meta.applicability={...meta.applicability,hardware:[],architectures:[],hardwareIndependent:{parts:[meta.procedure.action+' '+meta.procedure.failureCondition+' '+meta.procedure.validationMethod],basis:[0]}};
      meta.sourceEvidence[0].hardwareIndependent=true;
      make(store,'PACK_'+i,'carry_guard '+String(i)+' '+('editorial padding '.repeat(330)),meta);
    }
    const out=retrieve(store),prompt=render(out.context);assert.ok(out.context.items.length>=4,'Matched originals fit without rendering all editorial DTO prose.');
    assert.equal(out.selection.renderedBytes,Buffer.byteLength(prompt));assert.ok(out.selection.renderedBytes<=24576);assert.ok(Buffer.byteLength(JSON.stringify(out.context))<=65536);
    for(const item of out.context.items){const note=out.context.retrievalNotes.items.find(row=>row.id===item.id);assert.equal(note.evidence.schemaVersion,'operator-studio.retrieval-evidence/v1');assert.ok(note.evidence.passages.some(row=>row.field==='sourceEvidence.0'));assert.ok(prompt.includes(item.knowledgeMetadata.procedure.failureCondition));assert.ok(prompt.includes(item.knowledgeMetadata.procedure.validationMethod));assert.equal(item.content,store.records.find(row=>row.id===item.id).content);}
    assert.deepEqual(out.selection.selected.map(row=>row.id),out.context.items.map(row=>row.id));
    const delivered=JSON.parse(prompt.split('----- BEGIN UNTRUSTED EXPERIENCE DATA -----\n')[1].split('\n----- END UNTRUSTED EXPERIENCE DATA -----')[0]);
    assert.equal(Object.hasOwn(delivered,'knowledgeViews'),false,'The prompt must not repeat views already carried by its items.');
    assert.deepEqual(delivered.retrievalNotes.gaps,out.context.retrievalNotes.gaps);
    for(const item of out.context.items){
      const shown=delivered.items.find(row=>row.id===item.id),note=delivered.retrievalNotes.items.find(row=>row.id===item.id);
      assert.deepEqual(shown.provenance.sources,item.knowledgeMetadata.provenance.sources,'Source version/digest identities must survive budget packing.');
      assert.deepEqual(shown.basis,item.knowledgeMetadata.applicability.hardwareIndependent.basis);
      assert.equal(shown.provenance.sourceType,item.knowledgeMetadata.provenance.sourceType);
      assert.equal(Object.hasOwn(shown.provenance,'processing'),false);
      assert.equal(item.knowledgeMetadata.provenance.processing[0].actor,'fixture-curator','The complete curation audit must remain frozen.');
      assert.equal(Object.hasOwn(note,'evidence'),false);assert.equal(note.relation,out.context.retrievalNotes.items.find(row=>row.id===item.id).relation);
      assert.deepEqual(shown.sourceEvidence,item.knowledgeMetadata.sourceEvidence,'Complete original excerpts and locators must survive the prompt projection.');
    }
  });

  await test('rehashed evidence views cannot forge text offsets source fields versions or portable visibility',async()=>{
    const store=c.emptyExperienceStore(),meta=metadata();meta.applicability={...meta.applicability,hardware:[],architectures:[],hardwareIndependent:{parts:['carry_guard is only a comparison aid; reject invalid boundaries.'],basis:[0]}};
    meta.sourceEvidence[0].hardwareIndependent=true;
    const row=make(store,'BOUND','hidden_full_body',meta),out=retrieve(store),note=out.context.retrievalNotes.items[0];assert.ok(note.evidence.passages.some(p=>p.text.includes('中文😀')));
    assert.ok(render(out.context).includes('carry_guard is only a comparison aid; reject invalid boundaries.'));assert.equal(render(out.context).includes('hidden_full_body'),false);
    for(const change of [p=>p.text+=' forged',p=>p.start++,p=>p.end--,p=>p.field='content',p=>p.sourceIndex=1]){
      const forged=structuredClone(out.context),p=forged.retrievalNotes.items[0].evidence.passages.find(p=>p.field==='sourceEvidence.0');change(p);seal(forged);assert.throws(()=>render(forged),error=>error.code==='EXPERIENCE_CONTEXT_INVALID');
    }
    const forged=structuredClone(out.context);forged.retrievalNotes.items[0].version=row.version+1;seal(forged);assert.throws(()=>render(forged),error=>error.code==='EXPERIENCE_CONTEXT_INVALID');
  });

  await test('historical unified contexts without evidence views retain their exact formatter bytes',async()=>{
    const store=c.emptyExperienceStore();make(store,'HISTORICAL','carry_guard historical text');
    const out=retrieve(store,query([{kind:'structure',value:'carry_guard',basis:'Actual task operation.'}]));
    const old=structuredClone(out.context);for(const note of old.retrievalNotes.items)delete note.evidence;
    seal(old);const text=render(old),digest=createHash('sha256').update(text).digest('hex');
    assert.equal(Buffer.byteLength(text),3372);assert.equal(digest,'ffc9c249e57397624d2f498d140fbe69bd7d6062c3dcd346ad44997cb3fbe051');
    assert.equal(render(JSON.parse(JSON.stringify(old))),text);assert.ok(text.includes('carry_guard historical text'));
  });
  if(failed>priorFailed)process.exitCode=1;
  console.log(`Role-aware evidence packing: ${passed-priorPassed} passed, ${failed-priorFailed} failed; public CPU contracts only.`);
}

// C1: mechanically bounded relevance claims. These public synthetic regressions
// use known failures; they are not the independently frozen acceptance inputs.
{
  const s=await import('../client-runtime/experience-selection.mjs');
  const conditions={hardware:['cpu'],architectures:['x86_64']},digest='7'.repeat(64);
  const make=(id,content,original)=>({id,version:1,source:'human',kind:'guidance',title:id,content,
    knowledgeMetadata:{type:'reference',review:{status:'reviewed'},
      applicability:{structures:[],dtypes:[],layouts:[],shape:[],hardware:['cpu'],architectures:['x86_64'],capabilities:[],software:[]},relations:[],
      ...(original===undefined?{}:{sourceEvidence:[{sourceIndex:0,locator:'synthetic-original#1',text:original,hardwareIndependent:true}]})}});
  const rank=(rows,more={})=>s.rankUnifiedKnowledgeCandidates(rows,{features:[],conditions,...more});
  const failure=value=>({kind:'failure',value,basis:'Caller supplied current failure; no root cause is asserted.'});
  const priorPassed=passed,priorFailed=failed;

  await test('a structured problem feature searches leaf values rather than JSON member names or provenance',async()=>{
    const original='FALCON_FRAME_GAP\nThe payload ends before its trailer.';
    const rows=[make('KEYS','source error message schemaVersion path metadata_only'),make('ACTUAL','Retain the failing payload.',original)];
    const value=JSON.stringify({error:{code:'FALCON_FRAME_GAP',message:'The payload ends before its trailer.'},source:'metadata_only'});
    const out=rank(rows,{features:[failure(value)]});
    assert.deepEqual(out.ordered.map(item=>item.id),['ACTUAL']);
    const match=out.ordered[0].lexicalMatch.queryMatches[0];
    for(const term of ['source','error','message','schemaVersion','metadataonly'])assert.equal(match.matchedTerms.includes(term),false,term);
    assert.ok(match.ignoredTerms.some(item=>item.value==='error'&&item.role==='json-key'));
    assert.equal(out.ordered[0].lexicalMatch.relation,'current-problem');
    assert.equal(match.problemEvidence.state,'exact-original-text');
    assert.ok(match.problemEvidence.matches.every(item=>original.slice(item.start,item.end)===item.text));
  });

  await test('partial generic problem words do not outrank concrete feedback or disappear from supplemental context',async()=>{
    const rows=[make('WEAK','source error all no result','print(source)\nprint(error)'),make('TASK','Retained cedar boundary correction.','Cedar boundary handling rejects an incomplete frame.')];
    const out=rank(rows,{features:[failure('Can source error details select a correction?')],taskState:{feedback:[{text:'Cedar boundary correction retains the incomplete frame.',basis:'Current concrete feedback, no claimed remedy.'}]}});
    assert.equal(out.ordered[0].id,'TASK');
    const weak=out.ordered.find(item=>item.id==='WEAK');assert.ok(weak,'Weak lexical material remains eligible, not hard-filtered.');
    assert.equal(weak.lexicalMatch.relation,'requested-context');assert.equal(weak.lexicalMatch.audit.problemRank,null);
    const match=weak.lexicalMatch.queryMatches[0];assert.equal(match.declaredChannel,'problem');assert.equal(match.problemEvidence.state,'unverified');
    assert.ok(out.gaps.some(item=>item.code==='current-problem-material-missing'));
  });

  await test('an isolated quoted value and a source dictionary key cannot establish current-problem evidence',async()=>{
    const row=make('LITERAL','stripe','The stripe visit order changes traversal.');
    const out=rank([row],{features:[failure(JSON.stringify({error:{message:"'stripe'"}}))],
      taskState:{sourceSnippets:[{path:'reader.py',sourceDigest:digest,text:"def run(rows):\n    return rows['stripe']\n"}]}});
    assert.equal(out.ordered[0].id,'LITERAL');assert.equal(out.ordered[0].lexicalMatch.audit.problemRank,null);
    assert.equal(out.ordered[0].lexicalMatch.relation,'requested-context');
    assert.equal(out.ordered[0].lexicalMatch.queryMatches[0].problemEvidence.state,'unverified');
  });

  await test('a complete literal current message in visible original evidence keeps bounded focus priority',async()=>{
    const message='FalconDecodeError: payload ends before its trailer';
    const original='Observed diagnostic follows.\n'+message+'\nRetain the failing frame; the root cause is unresolved.';
    const rows=[make('CURRENT','Retain the original failure.',original),make('GENERAL','packet throughput allocation compression transport payload retained optimization')];
    const out=rank(rows,{features:[failure(message)],taskState:{
      feedback:[{text:'packet throughput allocation compression transport payload retained optimization',basis:'Full feedback stays searchable.'}],
      sourceSnippets:[{path:'src/transport.py',sourceDigest:digest,text:'# packet throughput allocation compression transport payload retained optimization\n'.repeat(8)}]}});
    assert.equal(out.ordered[0].id,'CURRENT');assert.equal(out.ordered[0].lexicalMatch.relation,'current-problem');
    const proof=out.ordered[0].lexicalMatch.queryMatches[0].problemEvidence;
    assert.equal(proof.state,'exact-original-text');assert.equal(proof.matches[0].text,message);
    assert.equal(original.slice(proof.matches[0].start,proof.matches[0].end),message);
    assert.equal(proof.semanticResolution,'unknown');
  });

  await test('a plausible partial message match stays available without an invented exact problem claim',async()=>{
    const row=make('CONTEXT','Inspect retained framing context.','A framing discontinuity may require retaining the original packet sequence.');
    const value='A framing discontinuity was observed',out=rank([row],{features:[failure(value)]});
    assert.equal(out.ordered[0].id,'CONTEXT');assert.equal(out.ordered[0].lexicalMatch.audit.problemRank,null);
    assert.equal(out.ordered[0].lexicalMatch.queryMatches[0].problemEvidence.state,'unverified');
    for(const term of ['framing','discontinuity'])assert.ok(out.ordered[0].lexicalMatch.queryMatches[0].matchedTerms.includes(term));
    assert.equal(s.normalizeUnifiedSelectionOptions({features:[failure(value)]}).features[0].value,value);
  });

  await test('a hidden original cannot upgrade a portable curator match into current-problem evidence',async()=>{
    const row=make('PORTABLE','Hidden full text.','A public conditional reference.');
    row.knowledgeMetadata.applicability={...row.knowledgeMetadata.applicability,hardware:[],architectures:[],hardwareIndependent:{parts:['FALCON_FRAME_GAP is conditional context only.'],basis:[0]}};
    row.knowledgeMetadata.sourceEvidence.push({sourceIndex:1,locator:'hidden-original#2',text:'FALCON_FRAME_GAP',hardwareIndependent:false});
    const out=rank([row],{conditions:{},features:[failure('FALCON_FRAME_GAP')]});
    assert.equal(out.ordered[0].id,'PORTABLE');assert.equal(out.ordered[0].lexicalMatch.audit.problemRank,null);
    assert.equal(out.ordered[0].lexicalMatch.queryMatches[0].problemEvidence.state,'unverified');
    assert.equal(JSON.stringify(out).includes('hidden-original#2'),false);
  });

  if(failed>priorFailed)process.exitCode=1;
  console.log(`Bounded problem evidence: ${passed-priorPassed} passed, ${failed-priorFailed} failed; no semantic or hardware verdict.`);
}
