// Independent, hardware-free replay of selected real capability-test inputs.
// This is a test of production retrieval/query ports, not a second product entry.
// No Runtime, Agent, Queue, model, network, Python, or GPU is constructed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoundExperienceService } from '../client-runtime/application/round-experience-service.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { emptyExperienceStore, validateExperienceStore, formatExperienceContext, EXPERIENCE_LIMITS } from '../client-runtime/experience-contract.mjs';
import { UNIFIED_KNOWLEDGE_POLICY_VERSION, buildKnowledgeSourceSnippets, normalizeUnifiedSelectionOptions } from '../client-runtime/experience-selection.mjs';
import { semanticSnapshotDigest, semanticSnapshotIssues } from '../client-runtime/semantic-snapshot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE = 'output/agent-capability-20261025/';
const OUTPUT_ROOT = path.resolve(ROOT, EVIDENCE, 'recall-repair-1');
const RENDER_LIMIT = 24 * 1024;
const bytes = value => Buffer.byteLength(value, 'utf8');
const sha = value => createHash('sha256').update(value).digest('hex');
const clone = value => structuredClone(value);
const identity = value => `${value.id}@${value.version}`;
const rendered = context => formatExperienceContext(context, { projectId: context.projectId, missionId: context.missionId, roundId: context.roundId });
const constants = [
  ['c6-silu-state', 'continuation-6/audit-readback/experiment/evidence/slot-01/data/mock-db.json', 4807271, 'efb60953d097c848a7fb868f814891438e84c87fb17bf9f2d077c69d96d4cd91'],
  ['c6-gelu-state', 'continuation-6/audit-readback/experiment/evidence/slot-02/data/mock-db.json', 806146, 'b60fd84978474e37b07a7f6ac5c423f895b65fc473495714a5a9ba2a267799ca'],
  ['c7-residual-state', 'continuation-7/audit-readback/experiment/evidence/slot-03/data/mock-db.json', 806504, '79156d5fe9e2c646ced46a420268b9fa4801ab240250a98f990594ce4d2b8be3'],
  ['c6-silu-knowledge', 'continuation-6/audit-readback/experiment/evidence/slots/01-CA01-on/knowledge-before.json', 148342, 'ed0ac5f0650d697961636cbb05980938ca686f428fcc7fd33f4359ca0f152aad'],
  ['c6-gelu-knowledge', 'continuation-6/audit-readback/experiment/evidence/slots/02-CA02-on/knowledge-before.json', 148342, '1e3a9e831c2bb8eba1ad6dc2546da6c6027c9675fccd6b15a79c13eb44bd5971'],
  ['c7-residual-knowledge', 'continuation-7/audit-readback/experiment/evidence/slots/03-CA03-on/knowledge-before.json', 148342, 'd11ab1450def10bc8867405185fbdf68568610251bb6a3af3700bb658f9ed245'],
  ['c6-silu-round3', 'continuation-6/audit-readback/experiment/evidence/continuation-6/slots/01-CA01-on/round-3.json', 8860427, 'a8e0a46a7e413a78c0d8ae32fdbbaabe007c6176ba561afcdad8abf0ba09cd48'],
  ['c5-int4-round1', 'continuation-5/audit-readback/experiment/evidence/continuation-5/slots/36-CA24-on/round-1.json', 3066631, '5c82ba3559eee318bc4cd8b4b6ec8b40282262d47dfc533f6d00bbbdbbae8ce7'],
  ['c5-int4-round2', 'continuation-5/audit-readback/experiment/evidence/continuation-5/slots/36-CA24-on/round-2.json', 6083954, 'f013abaa51632a0baa50d37d730d7ecfbfce4d70e65fc0761690aef47102f238'],
];
const inputs = new Map();
const report = {
  schemaVersion: 'operator-studio.recall-guidance-replay/v1',
  boundaries: { modelCalls: 0, gpuTasks: 0, agentRuns: 0, missionCreations: 0, runtimeStarts: 0,
    queueSubmissions: 0, networkRequests: 0, endToEndTests: 0, historicalWrites: 0,
    renderedByteLimit: RENDER_LIMIT, contextByteLimit: 65536 },
  inputPins: [], embeddedSourcePins: [], sourcePins: [], cases: [],
  meaning: 'Actual selected historical task/knowledge bytes replayed through production retrieval. This proves bounded software applicability and delivery only; no Agent adoption, hardware benefit, or knowledge causal benefit. A stage is not an equivalent-implementation detector. Unspecified modification authority remains a gap and requires source/scope inspection; a suggestion is not edit authorization.',
};
let failed = 0;
const test = async (id, semanticExpected, action) => {
  const result = { id, semanticExpected, status: 'failed' };
  report.cases.push(result);
  try { await action(result); result.status = 'passed'; }
  catch (error) { failed++; result.error = { name: error.name, code: error.code ?? null, message: error.message, stack: error.stack }; }
};

for (const [name, relative, length, digest] of constants) {
  const relativePath = EVIDENCE + relative;
  const raw = await readFile(path.join(ROOT, relativePath));
  assert.equal(raw.length, length, `${name}: original byte length changed`);
  assert.equal(sha(raw), digest, `${name}: original SHA-256 changed`);
  inputs.set(name, JSON.parse(raw));
  report.inputPins.push({ name, path: relativePath, bytes: length, sha256: digest });
}
for (const relative of ['client-runtime/experience-selection.mjs', 'client-runtime/experience-contract.mjs',
  'client-runtime/application/experience-service.mjs', 'client-runtime/application/round-experience-service.mjs', 'client-runtime/local-server.mjs']) {
  const raw = await readFile(path.join(ROOT, relative));
  report.sourcePins.push({ path: relative, bytes: raw.length, sha256: sha(raw) });
}

// Real round.state is the original post-generation, pre-device state carrying
// the query's original prior facts; finalState includes the later result and
// cannot be used to decide that same retrieval's initial/optimization stage.
const originalState = name => inputs.get(name).state ?? inputs.get(name).finalState ?? inputs.get(name);
const owningMission = state => {
  const mission = state.missions.find(item => item.id === state.activeMissionId);
  assert.ok(mission, 'original active Mission identity must exist');
  return mission;
};
const storeFor = payload => {
  const store = { ...emptyExperienceStore(), revision: payload.repositoryRevision, records: clone(payload.experiences) };
  validateExperienceStore(store);
  return store;
};
const sourceFiles = new Map();
const addSource = (text, digest, fromInput, pointer, expectedBytes) => {
  const normalized = digest.replace(/^sha256:/u, '');
  assert.equal(sha(text), normalized, `${fromInput}${pointer}: full source digest must equal historical reader digest`);
  if (expectedBytes !== undefined) assert.equal(bytes(text), expectedBytes);
  sourceFiles.set(normalized, { path: 'run.py', sourceDigest: normalized, text });
  report.embeddedSourcePins.push({ name: `embedded-source-${sourceFiles.size}`, embeddedIn: fromInput, pointer,
    bytes: bytes(text), sha256: normalized });
};
const c5seed = inputs.get('c5-int4-round1').finalState.iterationStats.roundExperienceSelection.query.taskState.sourceSnippets[0];
addSource(c5seed.text, c5seed.sourceDigest, 'c5-int4-round1', '/finalState/iterationStats/roundExperienceSelection/query/taskState/sourceSnippets/0/text', 442);
for (const [name, expectedBytes] of [['c5-int4-round1', 7230], ['c6-silu-round3', 3684]]) {
  const file = inputs.get(name).frozen.bundle.files.find(item => item.path === 'run.py');
  assert.equal(file.encoding, 'base64');
  const raw = Buffer.from(file.content, 'base64');
  assert.equal(raw.length, file.size);
  assert.equal(sha(raw), file.digest.replace(/^sha256:/u, ''));
  addSource(raw.toString('utf8'), file.digest, name, '/frozen/bundle/files/run.py/content(base64)', expectedBytes);
}
for (const name of ['c6-gelu-state', 'c7-residual-state']) {
  const snippet = inputs.get(name).iterationStats.roundExperienceSelection.query.taskState.sourceSnippets[0];
  addSource(snippet.text, snippet.sourceDigest, name, '/iterationStats/roundExperienceSelection/query/taskState/sourceSnippets/0/text');
}
const sourceForState = state => {
  const old = state.iterationStats.roundExperienceSelection.query.taskState?.sourceSnippets ?? [];
  const digests = [...new Set(old.map(item => item.sourceDigest.replace(/^sha256:/u, '')))];
  assert.equal(digests.length, 1, 'one real operator source must retain one exact full-file digest');
  const file = sourceFiles.get(digests[0]);
  assert.ok(file, 'full original source is unavailable; never promote prefix text to complete source');
  const snippets = buildKnowledgeSourceSnippets([clone(file)], { origin: 'observed-workspace' });
  assert.ok(snippets.length <= 4 && snippets.every(item => item.text.length <= 2000));
  assert.ok(snippets.reduce((total, item) => total + bytes(item.text), 0) <= 8192);
  assert.equal(snippets.map(item => item.text).join(''), file.text, 'the selected small single-file operator must have full literal coverage');
  assert.ok(snippets.every(item => item.sourceDigest === file.sourceDigest));
  return { file, snippets };
};
const serviceFor = (store, state) => {
  const repository = { read: async () => clone(store), transact: async () => { throw new Error('Replay must never write experience records'); } };
  const asOf = state.iterationStats.roundExperience.asOf;
  const api = createExperienceService({ repository, now: () => asOf, createId: () => { throw new Error('Replay must never create an experience'); } });
  const originalQuery = clone(state.iterationStats.roundExperienceSelection.query);
  const { snippets } = sourceForState(state);
  const service = createRoundExperienceService({ experienceService: api,
    resolveAccess: ({ mission }) => ({ projectId: mission.projectId, allowedProjectIds: [] }),
    verifyObservationEvidence: async () => { throw new Error('Recall must never collect or verify device observations'); },
    readKnowledgeSource: async () => clone(snippets), timers: { setTimeout, clearTimeout },
    selectionPolicyVersion: UNIFIED_KNOWLEDGE_POLICY_VERSION,
    experienceCondition: originalQuery.experienceCondition, nowMs: () => Date.parse(asOf), timeoutMs: 3000 });
  return { api, service, originalQuery };
};
const originalQueryFor = state => ({ projectId: owningMission(state).projectId, missionId: state.activeMissionId,
  roundId: state.iterationStats.roundExperience.roundId, scope: clone(state.iterationStats.roundExperience.scope),
  selection: clone(state.iterationStats.roundExperienceSelection.query) });
const summarized = ({ context, selection }) => ({
  query: clone(selection.query), scope: clone(context.scope), conditions: clone(selection.conditions),
  contextBytes: bytes(JSON.stringify(context)), renderedBytes: bytes(rendered(context)),
  selected: context.items.map(item => ({ id: item.id, version: item.version, source: item.source, kind: item.kind,
    useAs: item.useAs, title: item.title, recordSha256: sha(JSON.stringify(Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'useAs')))),
    applicability: selection.selected.find(entry => identity(entry) === identity(item))?.applicability ?? null,
    guidance: item.knowledgeMetadata ? { procedure: clone(item.knowledgeMetadata.procedure), applicability: clone(item.knowledgeMetadata.applicability),
      sourceEvidence: clone(item.knowledgeMetadata.sourceEvidence) } : null })),
  excluded: clone(selection.excluded), gaps: clone(selection.gaps),
  renderedSha256: sha(rendered(context)),
});
const checkLimits = replay => {
  assert.equal(EXPERIENCE_LIMITS.contextBytes, 65536, 'original 64 KiB context budget must not increase');
  assert.ok(replay.renderedBytes <= RENDER_LIMIT, `rendered ${replay.renderedBytes} bytes exceeds original 24 KiB`);
  assert.ok(replay.contextBytes <= 65536, 'original context budget exceeded');
};
const freshReplay = async (name, payload) => {
  const state = clone(originalState(name));
  const mission = owningMission(state);
  const store = storeFor(payload);
  const { api, service } = serviceFor(store, state);
  const query = await service.buildQueryWithSource({ state, mission, roundId: `${mission.id}:recall-replay:1` });
  assert.equal(query.selection.purpose, 'guidance', 'fresh production query must explicitly request strict guidance');
  // Only cloned local state loses its old frozen retrieval. This admits a fresh
  // retrieval preparation, not an Agent round, budget renewal, or original write.
  for (const key of ['roundExperience', 'roundExperienceSelection', 'roundExperienceStatus', 'roundBudget']) delete state.iterationStats[key];
  const context = await service.prepare({ state, mission, roundId: query.roundId });
  const selection = state.iterationStats.roundExperienceSelection;
  const direct = await api.retrieveWithSelection(query);
  assert.deepEqual(context, direct.context, 'production prepare and standalone actual retrieve must agree');
  assert.deepEqual(selection.selected, direct.selection.selected, 'production prepare selected identities differ');
  const result = summarized({ context, selection });
  result.query = clone(query);
  const { file, snippets } = sourceForState(originalState(name));
  result.source = { path: file.path, bytes: bytes(file.text), sha256: file.sourceDigest,
    windows: snippets.map(item => ({ path: item.path, chars: item.text.length, bytes: bytes(item.text), sourceDigest: item.sourceDigest })),
    completeLiteralCoverage: snippets.map(item => item.text).join('') === file.text };
  checkLimits(result);
  assert.ok(context.items.every(item => item.useAs !== 'conditional-reference'), 'guidance cannot include unknown conditional references');
  return { state, mission, store, api, service, context, selection, query, result };
};
const beforeReplay = async (name, payload) => {
  const state = originalState(name), store = storeFor(payload), { api } = serviceFor(store, state);
  const query = originalQueryFor(state);
  assert.ok(!Object.hasOwn(query.selection, 'purpose'), 'old frozen query must keep its omitted purpose');
  const output = await api.retrieveWithSelection(query);
  return summarized(output);
};
const wrongFamily = item => /GEMM|Softmax|RMSNorm|量化|LayerNorm|RoPE|流水线/iu.test(item.title);
const pointwise = [
  ['c6-silu', 'c6-silu-state', 'c6-silu-knowledge'],
  ['c6-bias-gelu', 'c6-gelu-state', 'c6-gelu-knowledge'],
  ['c7-gated-residual', 'c7-residual-state', 'c7-residual-knowledge'],
];
for (const [id, stateName, knowledgeName] of pointwise) await test(id,
  'The real pointwise frozen contract has no matrix contraction or row-reduction; imported GEMM/Softmax/RMSNorm/quantization guidance must not be delivered. Zero suitable methods is an explicit gap, not a successful optimization.', async row => {
    const payload = inputs.get(knowledgeName);
    assert.equal(payload.experiences.length, 18, 'use the complete original 18-item imported knowledge set');
    row.before = await beforeReplay(stateName, payload);
    assert.ok(row.before.selected.some(wrongFamily), 'historical replay must reproduce the mismatched references');
    const replay = await freshReplay(stateName, payload); row.after = replay.result;
    assert.equal(row.after.selected.length, 0, 'the real pointwise task has no applicable imported method or ABI problem; no external item is useful');
    assert.ok(!replay.query.selection.conditions.structures.some(value => ['gemm', 'matrix-multiplication'].includes(value)), 'pointwise formula must not be guessed to be matrix multiplication');
    assert.ok(row.after.excluded.length > 0, 'no-match must retain explicit refusal evidence');
  });

for (const name of ['c5-int4-round1', 'c5-int4-round2']) await test(name,
  'The real initial INT4 source needs a Triton implementation, so only base blocking construction is actionable. The real optimization parent already contains that construction and tile/grouping controls, so only missing delta guidance is actionable. Every selected item has an explicit semantic expectation.', async row => {
    const payload = inputs.get(name).experiences;
    row.before = await beforeReplay(name, payload);
    const replay = await freshReplay(name, payload); row.after = replay.result;
    assert.ok(replay.query.selection.conditions.structures.includes('matrix-multiplication'), 'frozen rank-two matrix formula must supply its canonical matrix-multiplication condition');
    const expectedTitles = name === 'c5-int4-round1' ? ['GEMM：基础分块构造与精度、尾部边界']
      : ['GEMM：用分组程序顺序检验 L2 数据复用假设', 'GEMM：分层 tile 与并行度、寄存器资源的权衡'];
    row.selectedSemanticExpectations = expectedTitles.map(title => ({ title, basis: name === 'c5-int4-round1'
      ? '442-byte PyTorch seed has no Triton kernel, so base construction is missing; tile/grouping control changes have no existing control point.'
      : '7230-byte frozen parent has an existing blocked Triton kernel and fixed tile launch values; changing grouping or one tile dimension is a concrete delta. Base construction and unrelated ABI checks repeat existing work or lack a current problem.' }));
    assert.deepEqual(row.after.selected.map(item => item.title).sort(), expectedTitles.slice().sort(), 'every selected guidance item must meet the independent task-stage semantic expectation');
    assert.equal(replay.query.selection.taskState.guidanceStage, name === 'c5-int4-round1' ? 'initial' : 'optimization');
    assert.equal(replay.query.selection.taskState.sourceDigest, row.after.source.sha256, 'method guidance must bind the exact complete current parent');
    if (name === 'c5-int4-round2') assert.ok(replay.query.selection.taskState.sourceSnippets.some(item => /def _|@triton\.jit|BLOCK_[MNK]/u.test(item.text)), 'actual optimization context must include kernel and tile control points after fixture data');
    for (const blocking of row.after.selected) {
      assert.equal(blocking.useAs, 'suggestion');
      const original = payload.experiences.find(item => identity(item) === identity(blocking));
      assert.deepEqual(blocking.guidance.procedure, original.knowledgeMetadata.procedure, 'action/refusal/validation content changed');
      assert.ok(['action', 'expectedObservation', 'failureCondition', 'validationMethod'].every(key => blocking.guidance.procedure[key]?.length > 20), 'guidance lacks an actionable bounded experiment/refusal description');
      assert.ok(blocking.guidance.sourceEvidence?.length > 0, 'guidance lost original source support');
    }
  });

await test('c6-three-real-observations',
  'All three original same-task execution observations must survive the fixed context/rendered budget before optional external suggestions. Full original identity/content/evidence remain immutable; observations are not new method or Gate authority.', async row => {
    const payload = inputs.get('c6-silu-round3').experiences;
    const observations = payload.experiences.filter(item => item.source === 'execution');
    assert.equal(observations.length, 3);
    row.originalObservations = observations.map(item => ({ id: item.id, version: item.version, evidenceKey: item.evidenceKey, sha256: sha(JSON.stringify(item)) }));
    row.before = await beforeReplay('c6-silu-state', payload);
    assert.equal(row.before.excluded.filter(item => observations.some(record => identity(record) === identity(item)) && item.reason === 'budget-rendered').length, 3,
      'before replay must reproduce the three real budget-rendered omissions');
    const replay = await freshReplay('c6-silu-state', payload); row.after = replay.result;
    for (const original of observations) {
      const picked = replay.context.items.find(item => identity(item) === identity(original));
      assert.ok(picked, `real execution observation ${original.id} dropped`);
      assert.deepEqual(Object.fromEntries(Object.entries(picked).filter(([key]) => key !== 'useAs')), original, 'recalled observation bytes/identity changed');
      assert.equal(picked.useAs, 'observation');
      assert.ok(!row.after.excluded.some(item => identity(item) === identity(original)), 'picked observation also excluded');
    }
    const sources = replay.context.items.map(item => item.source);
    assert.deepEqual(sources, ['execution', 'execution', 'execution'], 'only three original useful facts should remain; generic ABI guidance has no current problem');
  });

// Controlled boundary mutations below are labeled synthetic. They derive from
// a real reviewed positive record and query; they never alter historical files.
await test('strict-guidance-negative-boundaries',
  'Unknown structures, unspecified applicability, mismatched hardware/layout and unknown/incompatible dtype cannot be delivered as applicable guidance; default omitted-purpose reference visibility stays backward compatible.', async row => {
    const original = inputs.get('c5-int4-round1');
    const replay = await freshReplay('c5-int4-round1', original.experiences);
    const positive = original.experiences.experiences.find(item => item.title === 'GEMM：基础分块构造与精度、尾部边界');
    assert.ok(positive); row.counterfactuals = [];
    const variants = [
      ['unknown-structure', record => record, query => { query.selection.conditions.structures = []; }],
      ['incompatible-hardware', record => { record.knowledgeMetadata.applicability.hardware = ['nvidia-gpu']; return record; }, () => {}],
      ['incompatible-layout', record => { record.knowledgeMetadata.applicability.layouts = ['strided']; return record; }, () => {}],
      ['unknown-dtype', record => { record.knowledgeMetadata.applicability.dtypes = ['float16']; return record; }, () => {}],
      ['incompatible-dtype', record => { record.knowledgeMetadata.applicability.dtypes = ['float16']; return record; }, query => { query.scope.dtype = ['float32']; query.selection.conditions.dtypes = ['float32']; }],
      ['unspecified-applicability', record => { delete record.knowledgeMetadata; return record; }, () => {}],
    ];
    for (const [name, mutateRecord, mutateQuery] of variants) {
      const record = mutateRecord(clone(positive)), query = clone(replay.query); mutateQuery(query);
      const store = storeFor({ repositoryRevision: 1, experiences: [record] });
      const { api } = serviceFor(store, original.finalState);
      const output = await api.retrieveWithSelection(query), result = summarized(output); checkLimits(result);
      row.counterfactuals.push({ id: name, synthetic: true, after: result });
      assert.equal(output.context.items.length, 0, `${name}: inadmissible guidance selected`);
      assert.ok(output.selection.excluded.some(item => item.id === record.id && item.reason.length), `${name}: refusal reason absent`);
    }
  });

await test('strict-source-stage-and-change-boundaries',
  'Actionable methods require a single exact current source binding and a known original round stage. Missing/conflicting source bindings and stage cannot pass; initial tasks reject delta-only methods, optimization tasks reject repeated base construction, and explicit edit-scope conflicts reject.', async row => {
    const original = inputs.get('c5-int4-round1');
    const initial = await freshReplay('c5-int4-round1', original.experiences);
    const optimized = await freshReplay('c5-int4-round2', inputs.get('c5-int4-round2').experiences);
    const base = original.experiences.experiences.find(item => item.title === 'GEMM：基础分块构造与精度、尾部边界');
    const tile = original.experiences.experiences.find(item => item.title === 'GEMM：分层 tile 与并行度、寄存器资源的权衡');
    assert.ok(tile.knowledgeMetadata.taskApplicability.requiredChanges.includes('tile-shape'));
    const variants = [
      ['missing-source-digest', base, initial.query, query => { delete query.selection.taskState.sourceDigest; }],
      ['missing-source-snippets', base, initial.query, query => { delete query.selection.taskState.sourceSnippets; }],
      ['conflicting-source-digest', base, initial.query, query => { query.selection.taskState.sourceDigest = 'a'.repeat(64); }],
      ['conflicting-window-digest', base, initial.query, query => { query.selection.taskState.sourceSnippets.push({ ...clone(query.selection.taskState.sourceSnippets[0]), sourceDigest: 'a'.repeat(64), path: 'observed-workspace/run.py#chars-0-1' }); }],
      ['multiple-source-files', base, initial.query, query => { query.selection.taskState.sourceSnippets.push({ ...clone(query.selection.taskState.sourceSnippets[0]), path: 'observed-workspace/other.py#chars-0-1' }); }],
      ['unknown-fragments-are-not-one-file', base, initial.query, query => {
        const snippet = clone(query.selection.taskState.sourceSnippets[0]);
        query.selection.taskState.sourceSnippets = [{ ...snippet, path: 'observed-workspace/a#one' }, { ...snippet, path: 'observed-workspace/a#two' }];
      }],
      ['unknown-stage', base, initial.query, query => { delete query.selection.taskState.guidanceStage; }],
      ['initial-rejects-existing-control-delta', tile, initial.query, () => {}],
      ['optimization-rejects-base-reconstruction', base, optimized.query, () => {}],
      ['forbidden-tile-shape', tile, optimized.query, query => { Object.assign(query.selection.taskState, { forbiddenChanges: ['tile-shape'], scopeBasis: 'Synthetic explicit no tile edits boundary.' }); }],
      ['allowed-changes-excludes-tile', tile, optimized.query, query => { Object.assign(query.selection.taskState, { allowedChanges: ['output-block-order'], scopeBasis: 'Synthetic exact allowed edit dimension boundary.' }); }],
    ];
    row.counterfactuals = [];
    for (const [id, record, originalQuery, mutate] of variants) {
      const query = clone(originalQuery); mutate(query);
      const { api } = serviceFor(storeFor({ repositoryRevision: 1, experiences: [record] }), originalState('c5-int4-round1'));
      if (['missing-source-digest', 'conflicting-source-digest'].includes(id)) {
        await assert.rejects(() => api.retrieveWithSelection(query), error => error.code === 'EXPERIENCE_INVALID'
          && error.message === 'unified source condition must agree with task state');
        row.counterfactuals.push({ id, synthetic: true, query, rejectedBeforeSelection: true,
          expectedPublicError: { code: 'EXPERIENCE_INVALID', message: 'unified source condition must agree with task state' } });
        continue;
      }
      const output = await api.retrieveWithSelection(query), result = summarized(output); checkLimits(result);
      row.counterfactuals.push({ id, synthetic: true, after: result });
      assert.equal(output.context.items.length, 0, `${id}: method without usable prerequisites was delivered`);
      assert.ok(output.selection.excluded.some(item => item.id === record.id && item.reason.startsWith('guidance-')), `${id}: explicit prerequisite refusal reason missing`);
    }
  });

await test('literal-source-window-budget-and-unknowns',
  'Production source windows are literal, full-digest-bound and limited to four 2000-character windows and 8192 UTF-8 bytes. Complete small single-file coverage includes the actual kernel; large files remain bounded partial context, Unicode remains valid, and malformed input cannot invent a binding.', async row => {
    row.checks = [];
    const checkWindows = (files, expectedFull = false) => {
      const snippets = buildKnowledgeSourceSnippets(files, { origin: 'replay-boundary' });
      assert.ok(snippets.length <= 4);
      assert.ok(snippets.reduce((total, item) => total + bytes(item.text), 0) <= 8192);
      for (const snippet of snippets) {
        assert.ok(snippet.text.length <= 2000);
        assert.equal(Buffer.from(snippet.text).toString('utf8'), snippet.text, 'must not split a surrogate pair');
        const match = snippet.path.match(/^replay-boundary\/(.+)#chars-(\d+)-(\d+)$/u);
        assert.ok(match, 'literal offsets required');
        const file = files.find(item => item.path === match[1]);
        assert.ok(file);
        assert.equal(snippet.text, file.text.slice(Number(match[2]), Number(match[3])));
        assert.equal(snippet.sourceDigest, file.sourceDigest);
      }
      if (expectedFull) assert.equal(snippets.map(item => item.text).join(''), files[0].text);
      row.checks.push({ sourceBytes: files.reduce((total, item) => total + bytes(item.text), 0), snippets: snippets.map(item => ({ path: item.path, bytes: bytes(item.text), chars: item.text.length, sourceDigest: item.sourceDigest })), full: expectedFull });
      return snippets;
    };
    const parent = sourceFiles.get('2290d50d020db3484d32ab0147ac7c858dc3f6c80c9f2fce693ab8f514f0dcbf');
    const full = checkWindows([parent], true);
    assert.equal(full.length, 4);
    assert.ok(full.slice(1).some(item => /def _|@triton\.jit|BLOCK_[MNK]/u.test(item.text)), 'old prefix-only reader omitted real kernel/control points');
    const large = 'header\n' + 'x'.repeat(12000) + '\nend-marker';
    const partial = checkWindows([{ path: 'large.py', sourceDigest: sha(large), text: large }]);
    assert.ok(partial.at(-1).text.endsWith('end-marker'));
    assert.ok(partial.map(item => item.text).join('') !== large);
    const unicode = '界😀'.repeat(5000);
    checkWindows([{ path: 'unicode.py', sourceDigest: sha(unicode), text: unicode }]);
    assert.deepEqual(buildKnowledgeSourceSnippets([], { origin: 'replay-boundary' }), []);
    for (const files of [
      [{ path: 'run.py', sourceDigest: 'unknown', text: 'x' }],
      [{ path: 'run.py', sourceDigest: 'a'.repeat(64), text: 'x', unsupported: true }],
      Array.from({ length: 33 }, (_, index) => ({ path: `file${index}.py`, sourceDigest: 'a'.repeat(64), text: 'x' })),
    ]) assert.throws(() => buildKnowledgeSourceSnippets(files, { origin: 'replay-boundary' }), error => error.code === 'EXPERIENCE_SELECTION_INVALID');
    assert.throws(() => buildKnowledgeSourceSnippets([{ path: 'p'.repeat(120), sourceDigest: 'a'.repeat(64), text: 'x' }], { origin: 'o'.repeat(120) }),
      error => error.code === 'EXPERIENCE_SELECTION_INVALID', 'individually bounded origin/path must still reject a composed path over 240 characters');
    assert.throws(() => normalizeUnifiedSelectionOptions({ taskState: { guidanceStage: 'unknown' } }), error => error.code === 'EXPERIENCE_SELECTION_INVALID');
  });

await test('conservative-frozen-math-projection',
  'A mathematical declaration can establish matrix structure only through the narrow frozen rank-two contract. Prose, quoted/commented/negated expressions, composites, ambiguous assignments, and shape/name conflicts stay unknown. Explicit frozen structures take precedence.', async row => {
    const original = inputs.get('c5-int4-round1');
    const originalFormula = owningMission(original.finalState).semanticSnapshot.semanticContract.math.formula;
    const variants = [
      ['prose-mention', snapshot => { snapshot.semanticContract.math.formula = originalFormula.replace('out=a@W, no bias and no TF32.', 'Example: out=a@W.'); }],
      ['quoted-expression', snapshot => { snapshot.semanticContract.math.formula = originalFormula.replace('out=a@W', '"out=a@W"'); }],
      ['comment-expression', snapshot => { snapshot.semanticContract.math.formula = originalFormula.replace('out=a@W', '# out=a@W'); }],
      ['negated-expression', snapshot => { snapshot.semanticContract.math.formula = originalFormula.replace('out=a@W', 'never out=a@W'); }],
      ['two-matrix-products', snapshot => { snapshot.semanticContract.math.formula += '; other=a@W'; }],
      ['composite-epilogue', snapshot => { snapshot.semanticContract.math.formula = originalFormula.replace('out=a@W, no bias and no TF32.', 'out=a@W+bias.'); }],
      ['duplicate-output', snapshot => { snapshot.semanticContract.math.formula += '; out=a'; }],
      ['duplicate-intermediate', snapshot => { snapshot.semanticContract.math.formula += '; W[k,n]=1'; }],
      ['semantic-spec-shape-conflict', snapshot => { snapshot.semanticContract.inputs.find(input => input.name === 'a').shape = ['M', 'N']; }],
      ['non-matrix-rank', snapshot => {
        snapshot.semanticContract.inputs.find(input => input.name === 'a').shape = ['M', 'K', 'N'];
        snapshot.testSpec.correctness.tensors.inputs.find(input => input.name === 'a').shape = ['M', 'K', 'N'];
      }],
      ['case-fold-dimension-collision', snapshot => {
        snapshot.semanticContract.inputs.find(input => input.name === 'packed').shape = ['k', 'N'];
        snapshot.testSpec.correctness.tensors.inputs.find(input => input.name === 'packed').shape = ['k', 'N'];
      }],
      ['undeclared-derived-index', snapshot => { snapshot.semanticContract.math.formula = originalFormula.replace('W[k,n]=', 'W[k,q]='); }],
      ['explicit-structure-priority', snapshot => { snapshot.semanticContract.execution.structures = ['declared-fixture-structure']; }],
    ];
    row.counterfactuals = [];
    for (const [id, mutate] of variants) {
      const state = clone(original.finalState), mission = owningMission(state);
      const snapshot = clone(mission.semanticSnapshot); mutate(snapshot);
      snapshot.digest = semanticSnapshotDigest(snapshot);
      assert.deepEqual(semanticSnapshotIssues(snapshot, { requireFrozen: true }), [], `${id}: synthetic frozen contract must remain valid`);
      mission.semanticSnapshot = snapshot;
      const { service } = serviceFor(storeFor(original.experiences), state);
      const query = service.buildQuery({ state, mission, roundId: `${mission.id}:projection-replay:1` });
      row.counterfactuals.push({ id, synthetic: true, semanticDigest: snapshot.digest,
        formula: snapshot.semanticContract.math.formula, conditions: clone(query.selection.conditions),
        structures: query.selection.features.filter(feature => feature.kind === 'structure') });
      assert.ok(!query.selection.conditions.structures.includes('matrix-multiplication'), `${id}: ambiguous formula was promoted to matrix guidance`);
      if (id === 'explicit-structure-priority') assert.deepEqual(query.selection.conditions.structures, ['declared-fixture-structure']);
    }
  });

await test('historical-inputs-remain-byte-identical',
  'Only an explicit test report may be written; all selected historical inputs and production modules retain the identity read at test start.', async row => {
    row.checked = [];
    for (const pin of [...report.inputPins, ...report.sourcePins]) {
      const raw = await readFile(path.join(ROOT, pin.path));
      assert.equal(raw.length, pin.bytes, `${pin.path}: bytes changed during test`);
      assert.equal(sha(raw), pin.sha256, `${pin.path}: digest changed during test`);
      row.checked.push(pin.path);
    }
  });

report.result = { passed: report.cases.length - failed, failed, recallSoftwareAcceptancePassed: failed === 0,
  actualAgentUseVerified: false, hardwareBenefitVerified: false, endToEndApproved: false };
const args = process.argv.slice(2);
if (args.length) {
  assert.equal(args.length, 2, 'supported syntax: --output <new JSON path under recall-repair-1>');
  assert.equal(args[0], '--output');
  const target = path.resolve(ROOT, args[1]);
  assert.ok(target.startsWith(OUTPUT_ROOT + path.sep) && target.endsWith('.json'), 'report output must be a JSON child of the dedicated recall-repair-1 evidence directory');
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ report: path.relative(ROOT, target), ...report.result }));
} else console.log(JSON.stringify(report, null, 2));
process.exitCode = failed ? 1 : 0;
