// Independent recall-only acceptance. Historical bytes are read, never executed.
// The production import/query/retrieve/format ports run with an in-memory store.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoundExperienceService } from '../client-runtime/application/round-experience-service.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { emptyExperienceStore, validateExperienceStore, formatExperienceContext, EXPERIENCE_LIMITS } from '../client-runtime/experience-contract.mjs';
import { buildKnowledgeSourceSnippets, UNIFIED_KNOWLEDGE_POLICY_VERSION } from '../client-runtime/experience-selection.mjs';
import { semanticSnapshotDigest, semanticSnapshotIssues } from '../client-runtime/semantic-snapshot.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'output/agent-capability-20261025/';
const OUTPUT_ROOT = path.resolve(ROOT, BASE, 'pointwise-knowledge-1');
const MATERIAL = 'docs/knowledge/cold-start-pointwise.json';
const clone = value => structuredClone(value);
const sha = value => createHash('sha256').update(value).digest('hex');
const bytes = value => Buffer.byteLength(value, 'utf8');
const strings = value => typeof value === 'string' ? value : value == null ? '' : Object.values(value).map(strings).join('\n');
const itemIdentity = value => `${value.id}@${value.version}`;
const stamp = () => new Date().toISOString();
const inputs = new Map(), sourceFiles = new Map(), replays = new Map();
const started = process.hrtime.bigint();
const report = {
  schemaVersion: 'operator-studio.elementwise-guidance-recall/v1', startedAt: stamp(),
  boundaries: { modelCalls: 0, networkRequests: 0, gpuTasks: 0, runtimeStarts: 0, agentRuns: 0,
    queueSubmissions: 0, missionCreations: 0, endToEndTests: 0, historicalWrites: 0,
    renderedBytesLimit: 24576, contextBytesLimit: 65536, sourceBytesLimit: 8192, sourceWindowLimit: 4 },
  inputPins: [], embeddedSourcePins: [], productionPins: [], testPins: [], cases: [],
  meaning: 'This is software recall and complete prompt delivery acceptance, not Agent adoption or hardware verification. Original completed facts alone determine real round stage. The untested current GELU/gated candidates remain initial/source-observation-only, so their optimization methods are not real positive cases. Synthetic domain cases never create facts, tests or authorization. Advice does not grant edit authority or demonstrate speedup.',
};
let failures = 0;
const test = async (id, semanticExpected, action) => {
  const row = { id, semanticExpected, status: 'failed' }; report.cases.push(row);
  try { await action(row); row.status = 'passed'; }
  catch (error) { failures++; row.error = { name: error.name, code: error.code ?? null, message: error.message, stack: error.stack }; }
};
const constants = [
  ['silu-state', 'continuation-6/audit-readback/experiment/evidence/slot-01/data/mock-db.json', 4807271, 'efb60953d097c848a7fb868f814891438e84c87fb17bf9f2d077c69d96d4cd91'],
  ['gelu-state', 'continuation-6/audit-readback/experiment/evidence/slot-02/data/mock-db.json', 806146, 'b60fd84978474e37b07a7f6ac5c423f895b65fc473495714a5a9ba2a267799ca'],
  ['gate-state', 'continuation-7/audit-readback/experiment/evidence/slot-03/data/mock-db.json', 806504, '79156d5fe9e2c646ced46a420268b9fa4801ab240250a98f990594ce4d2b8be3'],
  ['silu-knowledge', 'continuation-6/audit-readback/experiment/evidence/slots/01-CA01-on/knowledge-before.json', 148342, 'ed0ac5f0650d697961636cbb05980938ca686f428fcc7fd33f4359ca0f152aad'],
  ['gelu-knowledge', 'continuation-6/audit-readback/experiment/evidence/slots/02-CA02-on/knowledge-before.json', 148342, '1e3a9e831c2bb8eba1ad6dc2546da6c6027c9675fccd6b15a79c13eb44bd5971'],
  ['gate-knowledge', 'continuation-7/audit-readback/experiment/evidence/slots/03-CA03-on/knowledge-before.json', 148342, 'd11ab1450def10bc8867405185fbdf68568610251bb6a3af3700bb658f9ed245'],
  ['silu-round3', 'continuation-6/audit-readback/experiment/evidence/continuation-6/slots/01-CA01-on/round-3.json', 8860427, 'a8e0a46a7e413a78c0d8ae32fdbbaabe007c6176ba561afcdad8abf0ba09cd48'],
  ['gelu-write-protocol', 'continuation-6/audit-readback/experiment/evidence/slot-02/runtime/agent-bridge/claude-runs/claude_MVOWC7N7_327115D6.jsonl', 56451, '7d5efc8cd0324ceacfb39e3fa6943f3235711f13e4886b8039a5eda867eac8bc'],
  ['gate-write-protocol', 'continuation-7/audit-readback/experiment/evidence/slot-03/runtime/agent-bridge/claude-runs/claude_MVOZSJ45_5126C8FA.jsonl', 52968, '3501cf7dde1be2dbf697c59a81a4d9ac29f23a8383500811770bf71e76b6c704'],
];
for (const [name, relative, length, digest] of constants) {
  const file = BASE + relative, raw = await readFile(path.resolve(ROOT, file));
  assert.equal(raw.length, length, `${name}: historical byte count changed`);
  assert.equal(sha(raw), digest, `${name}: historical SHA changed`);
  inputs.set(name, relative.endsWith('.jsonl') ? raw.toString('utf8').trimEnd().split(/\r?\n/u).map(line => JSON.parse(line)) : JSON.parse(raw));
  report.inputPins.push({ name, path: file, bytes: length, sha256: digest });
}
const materialRaw = await readFile(path.resolve(ROOT, MATERIAL));
const material = JSON.parse(materialRaw);
report.inputPins.push({ name: 'new-pointwise-material', path: MATERIAL, bytes: materialRaw.length, sha256: sha(materialRaw) });
assert.equal(material.sourceKey, 'official-pointwise-guidance');
assert.deepEqual(material.entries.map(entry => entry.key).sort(), ['silu-tile-delta', 'bias-gelu-exact-initial', 'bias-gelu-column-tile-delta', 'silu-gate-residual-rounded-initial', 'silu-gate-residual-tile-delta'].sort());
for (const file of ['client-runtime/experience-selection.mjs', 'client-runtime/experience-contract.mjs',
  'client-runtime/application/experience-service.mjs', 'client-runtime/application/round-experience-service.mjs',
  'client-runtime/local-server.mjs', 'client-runtime/kernel-wiki-import.mjs']) {
  const raw = await readFile(path.resolve(ROOT, file));
  report.productionPins.push({ path: file, bytes: raw.length, sha256: sha(raw) });
}
for (const file of ['tests/elementwise-guidance-recall-test.mjs', 'tests/elementwise-guidance-recall-test.md']) {
  const raw = await readFile(path.resolve(ROOT, file)); report.testPins.push({ path: file, bytes: raw.length, sha256: sha(raw) });
}
const officialSources = new Map();
for (const [index, file, length, digest] of [
  [0, 'triton-vector-add.py', 5644, '842430949e0ccde4fbce07606cce3ac4bac36bf21b2b12619a31b795ca4029b3'],
  [1, 'pytorch-activation.py', 58405, '79dfe46d31be2e8e8ce68908838f42eb83ecc2ffb364e065149d112c8afc8e02'],
]) {
  const relative = `${BASE}pointwise-knowledge-1/sources/${file}`, raw = await readFile(path.resolve(ROOT, relative));
  assert.equal(raw.length, length); assert.equal(sha(raw), digest);
  officialSources.set(index, { text: raw.toString('utf8'), digest });
  report.inputPins.push({ name: `official-source-${index}`, path: relative, bytes: length, sha256: digest });
}
const addSource = (name, text, digest, length, pointer) => {
  const actual = digest.replace(/^sha256:/u, '');
  assert.equal(sha(text), actual, `${name}: complete source SHA differs`);
  assert.equal(bytes(text), length, `${name}: complete source bytes differ`);
  const file = { path: 'run.py', sourceDigest: actual, text }; sourceFiles.set(name, file);
  report.embeddedSourcePins.push({ name, pointer, bytes: length, sha256: actual }); return file;
};
const siluFrozen = inputs.get('silu-round3').frozen.bundle.files.find(file => file.path === 'run.py');
assert.equal(siluFrozen.encoding, 'base64');
addSource('silu-current', Buffer.from(siluFrozen.content, 'base64').toString('utf8'), siluFrozen.digest, 3684, 'silu-round3#/frozen/bundle/files/run.py/content(base64)');
for (const [kind, length, digest] of [['gelu', 154, '63c3fac5d63e3cde967de6e4483bfa6ce211ff4a6886e77e48299e73fe12c6eb'], ['gate', 124, '465f7a74af276175f8eac24c539d6092495e29ca5594b235035e4fd72e886410']]) {
  const snippet = inputs.get(`${kind}-state`).iterationStats.roundExperienceSelection.query.taskState.sourceSnippets[0];
  assert.equal(snippet.sourceDigest.replace(/^sha256:/u, ''), digest);
  addSource(`${kind}-seed`, snippet.text, digest, length, `${kind}-state#/iterationStats/roundExperienceSelection/query/taskState/sourceSnippets/0/text`);
}
// Recover only the exact selected full file from successful historical Write
// protocol. This is a read of already retained bounded JSONL, not a new Agent run.
for (const [kind, length, digest, toolId] of [
  ['gelu', 3507, '180a5d92eadea3f3c22fbffca306b26ea97b02041f6d305fae23953e1bf1ef28', 'call_00_uz9V1AaK989fPQtVRtAt1992'],
  ['gate', 3598, '1744cf27d0bbb4d2e335b7110faeb1662adc05a1ffbe8b48981bc01370fd0618', 'call_00_nRyhe0XXxXSAYTOBk8WY3740'],
]) {
  const blocks = inputs.get(`${kind}-write-protocol`).flatMap(row => row.message?.content ?? []);
  const writes = blocks.filter(block => block.type === 'tool_use' && ['Write', 'Edit', 'MultiEdit'].includes(block.name));
  assert.equal(writes.length, 1, `${kind}: ambiguous source mutation history`);
  const write = writes[0]; assert.equal(write.name, 'Write'); assert.equal(write.id, toolId);
  assert.ok(write.input.file_path.replaceAll('\\', '/').endsWith('/repository/run.py'));
  const ack = blocks.find(block => block.type === 'tool_result' && block.tool_use_id === toolId);
  assert.ok(ack && !ack.is_error && /success|updated|written/iu.test(strings(ack.content)), `${kind}: successful original Write acknowledgement missing`);
  addSource(`${kind}-current`, write.input.content, digest, length, `${kind}-write-protocol#/tool_use/${toolId}/input/content`);
}
const stateFor = kind => clone(inputs.get(`${kind}-state`));
const missionFor = state => state.missions.find(mission => mission.id === state.activeMissionId);
const storeFor = kind => {
  const payload = inputs.get(`${kind}-knowledge`);
  assert.equal(payload.experiences.length, 18);
  const value = { ...emptyExperienceStore(), revision: payload.repositoryRevision, records: clone(payload.experiences) };
  validateExperienceStore(value); return value;
};
const newId = (projectId, key) => `ki-${sha(projectId).slice(0, 16)}-${sha(canonicalJson([material.sourceKey, key]))}`;
const keyForId = (projectId, id) => material.entries.find(entry => newId(projectId, entry.key) === id)?.key ?? null;
const sourceWindows = source => {
  const snippets = buildKnowledgeSourceSnippets([clone(source)], { origin: 'observed-workspace' });
  assert.equal(snippets.map(snippet => snippet.text).join(''), source.text, 'bounded single file must retain complete literal coverage');
  assert.ok(snippets.length <= 4 && snippets.every(snippet => snippet.text.length <= 2000));
  assert.ok(snippets.reduce((sum, snippet) => sum + bytes(snippet.text), 0) <= 8192);
  return snippets;
};
const createPorts = async (kind, sourceName, { importMaterial = true, state: suppliedState, payload } = {}) => {
  const state = suppliedState ?? stateFor(kind), mission = missionFor(state);
  const originalStore = payload ? { ...emptyExperienceStore(), revision: payload.repositoryRevision, records: clone(payload.experiences) } : storeFor(kind);
  validateExperienceStore(originalStore);
  let current = clone(originalStore), writes = 0;
  const asOf = state.iterationStats.roundExperience.asOf;
  const repository = {
    read: async () => clone(current),
    transact: async action => {
      const draft = clone(current), result = action(draft);
      if (result.changed) { draft.revision++; validateExperienceStore(draft); current = draft; writes++; }
      return clone(result.result);
    },
  };
  const api = createExperienceService({ repository, now: () => asOf, createId: () => { throw new Error('Deterministic import must not create an ordinary experience'); } });
  if (importMaterial) {
    const options = { projectId: mission.projectId, author: 'independent-pointwise-recall-test' };
    const preview = await api.previewImport(material, options);
    const imported = await api.applyImport(material, preview, options);
    assert.equal(imported.created, 5, 'actual import must create all five source-bound items in memory');
    assert.equal(current.records.length, originalStore.records.length + 5);
    assert.deepEqual(current.records.slice(0, originalStore.records.length), originalStore.records, 'import changed an original record');
    assert.equal(writes, 1, 'only the in-memory import may write');
  }
  const source = sourceFiles.get(sourceName); assert.ok(source);
  const snippets = sourceWindows(source);
  const service = createRoundExperienceService({ experienceService: api,
    resolveAccess: ({ mission: item }) => ({ projectId: item.projectId, allowedProjectIds: [] }),
    verifyObservationEvidence: async () => { throw new Error('No evidence collection is allowed in recall-only acceptance'); },
    readKnowledgeSource: async () => clone(snippets), timers: { setTimeout, clearTimeout },
    selectionPolicyVersion: UNIFIED_KNOWLEDGE_POLICY_VERSION,
    experienceCondition: state.iterationStats.roundExperienceSelection.query.experienceCondition,
    nowMs: () => Date.parse(asOf), timeoutMs: 3000 });
  return { state, mission, api, service, source, snippets, store: () => clone(current), writes: () => writes };
};
const promptFor = context => {
  const text = formatExperienceContext(context, { projectId: context.projectId, missionId: context.missionId, roundId: context.roundId });
  const json = text.split('----- BEGIN UNTRUSTED EXPERIENCE DATA -----\n')[1].split('\n----- END UNTRUSTED EXPERIENCE DATA -----')[0];
  return { text, projected: JSON.parse(json) };
};
const summarize = (ports, query, output) => {
  const { text, projected } = promptFor(output.context);
  assert.equal(EXPERIENCE_LIMITS.contextBytes, 65536);
  assert.ok(bytes(text) <= 24576, 'original rendered budget increased or overflowed');
  assert.ok(bytes(JSON.stringify(output.context)) <= 65536, 'original context budget overflowed');
  return { query: clone(query), conditions: clone(output.selection.conditions),
    source: { name: ports.source.path, bytes: bytes(ports.source.text), sha256: ports.source.sourceDigest,
      completeLiteralCoverage: true, windows: ports.snippets.map(snippet => ({ path: snippet.path, sourceDigest: snippet.sourceDigest, chars: snippet.text.length, bytes: bytes(snippet.text) })) },
    selected: output.context.items.map(item => ({ key: keyForId(ports.mission.projectId, item.id), id: item.id, version: item.version,
      title: item.title, source: item.source, kind: item.kind, useAs: item.useAs,
      recordDigest: contentDigest(canonicalJson(Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'useAs')))),
      applicability: output.selection.selected.find(entry => itemIdentity(entry) === itemIdentity(item))?.applicability ?? null,
      promptItem: clone(projected.items.find(entry => itemIdentity(entry) === itemIdentity(item))) })),
    excluded: clone(output.selection.excluded), gaps: clone(output.selection.gaps),
    renderedBytes: bytes(text), contextBytes: bytes(JSON.stringify(output.context)), renderedSha256: sha(text) };
};
const freshReplay = async (kind, sourceName, options) => {
  const ports = await createPorts(kind, sourceName, options);
  const query = await ports.service.buildQueryWithSource({ state: ports.state, mission: ports.mission, roundId: `${ports.mission.id}:pointwise-recall:1` });
  assert.equal(query.selection.purpose, 'guidance');
  assert.deepEqual(query.selection.conditions.structures, [], 'operator identity must not invent a mathematical structure');
  assert.deepEqual(query.selection.conditions.operators, [ports.mission.operator]);
  assert.equal(query.selection.conditions.semanticContractDigest, contentDigest(canonicalJson(ports.mission.semanticSnapshot.semanticContract)).replace(/^sha256:/u, ''));
  assert.equal(query.selection.conditions.sourceDigest, ports.source.sourceDigest);
  const frozenFacts = clone(ports.state.iterationStats.roundFacts ?? null);
  for (const key of ['roundExperience', 'roundExperienceSelection', 'roundExperienceStatus', 'roundBudget']) delete ports.state.iterationStats[key];
  const context = await ports.service.prepare({ state: ports.state, mission: ports.mission, roundId: query.roundId });
  const output = await ports.api.retrieveWithSelection(query);
  assert.deepEqual(context, output.context, 'fresh production prepare differs from actual standalone retrieve');
  assert.deepEqual(ports.state.iterationStats.roundFacts ?? null, frozenFacts, 'recall must not manufacture committed facts');
  assert.equal(ports.writes(), 1, 'query/retrieve/prepare must not write the experience store');
  const result = summarize(ports, query, output);
  assert.ok(result.selected.every(item => item.useAs !== 'conditional-reference'));
  const replay = { ...ports, query, output, result }; replays.set(sourceName, replay); return replay;
};
const selectedKeys = replay => replay.result.selected.map(item => item.key).sort();
const materialEntry = key => material.entries.find(entry => entry.key === key);
const assertFullDelivery = (replay, key, requirements) => {
  const selected = replay.result.selected.find(item => item.key === key); assert.ok(selected, `missing usable ${key}`);
  const record = replay.output.context.items.find(item => item.id === selected.id), entry = materialEntry(key);
  assert.equal(record.useAs, 'suggestion'); assert.equal(record.kind, 'guidance');
  assert.deepEqual(record.knowledgeMetadata.procedure, entry.knowledgeMetadata.procedure);
  assert.ok(['action', 'expectedObservation', 'failureCondition', 'validationMethod'].every(field => entry.knowledgeMetadata.procedure[field]?.trim().length));
  const view = replay.output.context.knowledgeViews.find(item => item.id === record.id);
  assert.ok(view, `${key}: portable parts view missing`);
  assert.deepEqual(selected.promptItem.parts, view.parts, `${key}: prompt truncated or changed reviewed parts`);
  assert.deepEqual(selected.promptItem.parts, entry.knowledgeMetadata.applicability.hardwareIndependent.parts, `${key}: complete reviewed parts not delivered`);
  const text = strings(selected.promptItem.parts);
  for (const [label, pattern] of requirements) assert.match(text, pattern, `${key}: rendered parts omit independent semantic requirement ${label}`);
  assert.ok(selected.promptItem.sourceEvidence.length > 0, `${key}: no original excerpts delivered`);
  for (const passage of selected.promptItem.sourceEvidence) {
    assert.ok(entry.knowledgeMetadata.sourceEvidence.some(original => canonicalJson(original) === canonicalJson(passage)), `${key}: source excerpt/provenance changed in formatter`);
  }
  return { key, actionPoint: requirements.map(([label]) => label), completePartsDelivered: true,
    originalExcerptCount: selected.promptItem.sourceEvidence.length, procedureDigest: contentDigest(canonicalJson(entry.knowledgeMetadata.procedure)),
    promptPartsDigest: contentDigest(canonicalJson(selected.promptItem.parts)) };
};

await test('material-has-exact-source-formula-and-original-excerpts',
  'Each new item binds exactly one real operator/semantic contract/spec/parent source plus float32. Official excerpts are re-sliced from exact cached upstream files, and task excerpts from the original frozen formula. Portable hardware metadata gives no target qualification.', async row => {
    row.checked = [];
    for (const entry of material.entries) {
      const kind = entry.key.startsWith('bias-gelu') ? 'gelu' : entry.key.startsWith('silu-gate') ? 'gate' : 'silu';
      const state = stateFor(kind), mission = missionFor(state), applicability = entry.knowledgeMetadata.applicability;
      const sourceName = entry.key.endsWith('initial') ? `${kind}-seed` : `${kind}-current`;
      assert.deepEqual(applicability.operators, [mission.operator]);
      assert.deepEqual(applicability.semanticContractDigests, [sha(canonicalJson(mission.semanticSnapshot.semanticContract))]);
      assert.deepEqual(applicability.testSpecDigests, [sha(canonicalJson(mission.semanticSnapshot.testSpec))]);
      assert.deepEqual(applicability.sourceDigests, [sourceFiles.get(sourceName).sourceDigest]);
      assert.deepEqual(applicability.dtypes, ['float32']);
      assert.deepEqual(applicability.structures, []); assert.deepEqual(applicability.hardware, []); assert.deepEqual(applicability.layouts, []);
      assert.equal(Boolean(entry.knowledgeMetadata.taskApplicability), !entry.key.endsWith('initial'));
      if (entry.knowledgeMetadata.taskApplicability) assert.deepEqual(entry.knowledgeMetadata.taskApplicability,
        { method: 'pointwise.resize-tile', requiredChanges: ['tile-shape'] });
      for (const excerpt of entry.knowledgeMetadata.sourceEvidence) {
        const original = officialSources.get(excerpt.sourceIndex); let text;
        if (original) {
          assert.equal(entry.knowledgeMetadata.provenance.sources[excerpt.sourceIndex].digest, original.digest);
          const match = excerpt.locator.match(/#L([0-9]+)-L([0-9]+)$/u); assert.ok(match, 'upstream excerpt needs exact original line locator');
          text = original.text.split('\n').slice(Number(match[1]) - 1, Number(match[2])).join('\n');
        } else {
          assert.equal(excerpt.sourceIndex, 2); assert.equal(excerpt.locator, `missions[id=${mission.id}].semanticSnapshot.semanticContract.math.formula`);
          const pin = report.inputPins.find(item => item.name === `${kind}-state`);
          assert.equal(entry.knowledgeMetadata.provenance.sources[2].digest, pin.sha256);
          text = mission.semanticSnapshot.semanticContract.math.formula;
        }
        assert.equal(excerpt.text, text, `${entry.key}: excerpt is not verbatim original`);
        row.checked.push({ key: entry.key, sourceIndex: excerpt.sourceIndex, locator: excerpt.locator, excerptDigest: contentDigest(text) });
      }
    }
    assert.equal(row.checked.length, 20);
  });

const positiveCases = [
  ['silu-current', 'silu', ['silu-tile-delta'], 'optimization',
    'The real 3684-byte prior SiLU implementation is already fused. Deliver only an existing BLOCK_SIZE delta; preserve exp2/math and NUM_WARPS, float32 semantics, tail masks, fixed matrix and no claimed speedup.',
    [['existing tile control', /BLOCK_SIZE/u], ['fixed warps', /NUM_WARPS|num_warps/u], ['float32 precision', /float32/u], ['tail/shape boundary', /mask|尾|边界/iu], ['hold current math', /exp2|数学|公式/iu], ['bounded validation/refusal', /拒|停止|失败|退回|回退/u]]],
  ['gelu-seed', 'gelu', ['bias-gelu-exact-initial'], 'initial',
    'The real 154-byte PyTorch seed has no Triton fusion. Deliver exact bias+GELU construction with bias[N], float32 contiguous tensors, erf/erfc, tails and no tanh approximation.',
    [['bias-column identity', /bias\s*\[\s*N\s*\]|bias.*\bN\b/u], ['exact erf', /erf|erfc/u], ['approximation refusal', /tanh/u], ['float32 precision', /float32/u], ['mask/tail safety', /mask|尾|边界/iu], ['new fused construction', /融合|fuse/iu]]],
  ['gate-seed', 'gate', ['silu-gate-residual-rounded-initial'], 'initial',
    'The real 124-byte seed can use fused loads/store only with explicit s, p and out float32 rounding/order preserved. Reject reassociation/FMA, approximation, quantization and in-place output.',
    [['float32 rounding', /float32/u], ['intermediate s and p', /\bs\b[\s\S]*\bp\b/u], ['rounding boundary', /舍入|round/iu], ['FMA/reassociation refusal', /FMA|重结合|重排/iu], ['fresh output/nonalias', /原地|in.place|新.*输出|独立.*输出/iu], ['gate/residual binding', /gate[\s\S]*residual/u]]],
];
for (const [sourceName, kind, expected, stage, semanticExpected, requirements] of positiveCases) await test(`actual-${sourceName}`, semanticExpected, async row => {
  const ports = await createPorts(kind, sourceName, { importMaterial: false });
  const beforeQuery = await ports.service.buildQueryWithSource({ state: ports.state, mission: ports.mission, roundId: `${ports.mission.id}:before-pointwise-import:1` });
  row.before = summarize(ports, beforeQuery, await ports.api.retrieveWithSelection(beforeQuery));
  assert.deepEqual(row.before.selected, [], 'old 18-item library unexpectedly has suitable pointwise methods');
  const replay = await freshReplay(kind, sourceName); row.after = replay.result;
  assert.deepEqual(selectedKeys(replay), expected.slice().sort(), 'every actual selected item must have a task-specific useful semantic expectation');
  assert.equal(replay.query.selection.taskState.guidanceStage, stage);
  row.selectedSemanticExpectations = expected.map(key => assertFullDelivery(replay, key, requirements));
});

for (const kind of ['gelu', 'gate']) await test(`actual-${kind}-current-fusion-is-not-new`,
  'This real already-fused current candidate has source observation only, no measured committed candidate facts. Keep initial stage; source-bound seed fusion must refuse and optimization delta must wait. Zero returned method is the correct unmet-prerequisite result, not a usable optimization claim.', async row => {
    const replay = await freshReplay(kind, `${kind}-current`); row.after = replay.result;
    row.stageEvidence = { classification: 'source-observation-only', appliedCandidateId: replay.state.appliedCandidateId ?? replay.mission.appliedCandidateId ?? null,
      roundFacts: clone(replay.state.iterationStats.roundFacts ?? null), observationContainsFullSourceIdentity: true, currentCandidateMeasured: false };
    assert.equal(replay.query.selection.taskState.guidanceStage, 'initial', 'untested fusion must not manufacture optimization stage');
    assert.deepEqual(selectedKeys(replay), [], 'already implemented fusion was proposed as new guidance');
    const initial = kind === 'gelu' ? 'bias-gelu-exact-initial' : 'silu-gate-residual-rounded-initial';
    const delta = kind === 'gelu' ? 'bias-gelu-column-tile-delta' : 'silu-gate-residual-tile-delta';
    assert.ok(replay.result.excluded.some(item => item.id === newId(replay.mission.projectId, initial) && item.reason), 'seed/current source mismatch needs an explicit refusal');
    assert.ok(replay.result.excluded.some(item => item.id === newId(replay.mission.projectId, delta) && item.reason === 'guidance-needs-existing-implementation'), 'real unknown optimization phase must refuse delta');
  });

await test('actual-silu-observations-and-actionable-delta-share-original-budget',
  'The three same-Mission real execution observations retain complete original identities/content before optional suggestions. The current SiLU tile delta must also remain usable in the actual store, without replacing observations or increasing the original prompt budget.', async row => {
    const payload = inputs.get('silu-round3').experiences;
    const observations = payload.experiences.filter(record => record.source === 'execution');
    assert.equal(observations.length, 3);
    const replay = await freshReplay('silu', 'silu-current', { payload }); row.after = replay.result;
    row.originalObservations = observations.map(record => ({ id: record.id, version: record.version,
      recordDigest: contentDigest(canonicalJson(record)), evidenceKey: record.evidenceKey }));
    for (const original of observations) {
      const recalled = replay.output.context.items.find(item => itemIdentity(item) === itemIdentity(original));
      assert.ok(recalled, `real observation ${original.id} was displaced`);
      assert.deepEqual(Object.fromEntries(Object.entries(recalled).filter(([key]) => key !== 'useAs')), original);
      assert.equal(recalled.useAs, 'observation');
      assert.ok(!replay.output.selection.excluded.some(item => itemIdentity(item) === itemIdentity(original)));
    }
    assert.deepEqual(replay.output.context.items.slice(0, 3).map(item => item.source), ['execution', 'execution', 'execution']);
    assert.deepEqual(replay.result.selected.filter(item => item.source !== 'execution').map(item => item.key), ['silu-tile-delta']);
    row.selectedSemanticExpectations = [assertFullDelivery(replay, 'silu-tile-delta', positiveCases[0][5])];
  });

const domainOutput = async (replay, query, keys) => {
  const wanted = keys.map(key => newId(replay.mission.projectId, key));
  const store = { ...emptyExperienceStore(), revision: 1, records: replay.store().records.filter(record => wanted.includes(record.id)) };
  validateExperienceStore(store);
  const api = createExperienceService({ repository: { read: async () => clone(store), transact: async () => { throw new Error('Synthetic domain retrieval is read-only'); } },
    now: () => replay.state.updatedAt ?? '2026-10-26T10:00:00.000Z', createId: () => { throw new Error('No synthetic experience writes'); } });
  const output = await api.retrieveWithSelection(query); return { output, result: summarize(replay, query, output) };
};
await test('operator-contract-spec-source-and-dtype-are-independent-and-conditions',
  'A matching operator token cannot bypass declared exact frozen semantic/spec/source identity, dtype or phase. Shape/layout are frozen semantic conditions tested separately, while portable metadata intentionally declares no hardware restriction. Every counterfactual is synthetic and does not edit original inputs.', async row => {
    row.counterfactuals = [];
    const original = replays.get('gelu-seed'); assert.ok(original, 'GELU actual positive setup unavailable');
    const variants = [
      ['cross-operator-silu', query => { query.selection.conditions.operators = ['silu']; query.scope.operator = 'silu'; }],
      ['cross-operator-gated', query => { query.selection.conditions.operators = ['silu_gate_residual']; query.scope.operator = 'silu_gate_residual'; }],
      ['operator-unknown', query => { delete query.selection.conditions.operators; }],
      ['semantic-digest-unknown', query => { delete query.selection.conditions.semanticContractDigest; }],
      ['semantic-digest-mismatch', query => { query.selection.conditions.semanticContractDigest = '1'.repeat(64); }],
      ['spec-digest-unknown', query => { delete query.selection.conditions.testSpecDigest; }],
      ['spec-digest-mismatch', query => { query.selection.conditions.testSpecDigest = '2'.repeat(64); }],
      ['source-condition-unknown', query => { delete query.selection.conditions.sourceDigest; }],
      ['source-condition-mismatch', query => { query.selection.conditions.sourceDigest = '3'.repeat(64); }],
      ['dtype-unknown', query => { query.scope.dtype = []; query.selection.conditions.dtypes = []; }],
      ['float16-incompatible', query => { query.scope.dtype = ['float16']; query.selection.conditions.dtypes = ['float16']; }],
      ['source-window-conflict', query => { query.selection.taskState.sourceSnippets[0].sourceDigest = '4'.repeat(64); }],
      ['unknown-stage', query => { delete query.selection.taskState.guidanceStage; }],
      ['already-optimization-no-rebuild', query => { query.selection.taskState.guidanceStage = 'optimization'; }],
    ];
    for (const [id, mutate] of variants) {
      const query = clone(original.query); mutate(query);
      if (id === 'source-condition-mismatch') {
        await assert.rejects(() => domainOutput(original, query, ['bias-gelu-exact-initial']),
          error => error.code === 'EXPERIENCE_INVALID' && error.message === 'unified source condition must agree with task state');
        row.counterfactuals.push({ id, synthetic: true, query, rejectedBeforeSelection: true,
          expectedPublicError: { code: 'EXPERIENCE_INVALID', message: 'unified source condition must agree with task state' } });
        continue;
      }
      const result = await domainOutput(original, query, ['bias-gelu-exact-initial']);
      row.counterfactuals.push({ id, synthetic: true, ...result.result });
      assert.equal(result.output.context.items.length, 0, `${id}: contradictory/unknown prerequisite selected`);
      assert.ok(result.output.selection.excluded.some(item => item.id === newId(original.mission.projectId, 'bias-gelu-exact-initial') && item.reason), `${id}: refusal reason missing`);
    }
  });

await test('changed-frozen-semantics-do-not-reuse-specialized-guidance',
  'Changing a valid re-signed frozen formula, tensor shape/dtype or test specification must change the automatic query identity and refuse specialized knowledge. This does not claim the changed contract is mathematically equivalent or valid for device execution.', async row => {
    row.counterfactuals = [];
    const variants = [
      ['gelu-tanh-approximation', 'gelu', 'gelu-seed', snapshot => { snapshot.semanticContract.math.formula = 'z=x+bias; out=0.5*z*(1+tanh(0.7978845608028654*(z+0.044715*z*z*z))) (approximate GELU)'; }],
      ['gelu-bias-wrong-axis', 'gelu', 'gelu-seed', snapshot => { snapshot.semanticContract.inputs.find(input => input.name === 'bias').shape = ['M']; }],
      ['gelu-output-dtype-drift', 'gelu', 'gelu-seed', snapshot => { snapshot.semanticContract.outputs[0].dtype = 'float16'; }],
      ['gelu-strided-layout', 'gelu', 'gelu-seed', snapshot => { snapshot.semanticContract.inputs[0].layout = 'strided'; }],
      ['gelu-unknown-layout', 'gelu', 'gelu-seed', snapshot => { delete snapshot.semanticContract.inputs[0].layout; }],
      ['gate-rounding-removed', 'gate', 'gate-seed', snapshot => { snapshot.semanticContract.math.formula = 'out = x*sigmoid(x)*gate+residual (reassociate allowed)'; }],
      ['gate-broadcast-input', 'gate', 'gate-seed', snapshot => { snapshot.semanticContract.inputs.find(input => input.name === 'gate').shape = ['N']; }],
      ['changed-test-spec', 'gelu', 'gelu-seed', snapshot => { snapshot.testSpec.correctness.tensors.inputs.find(input => input.name === 'bias').shape = ['M']; }],
    ];
    for (const [id, kind, sourceName, mutate] of variants) {
      const state = stateFor(kind), mission = missionFor(state), oldSnapshot = clone(mission.semanticSnapshot);
      mutate(mission.semanticSnapshot); mission.semanticSnapshot.digest = semanticSnapshotDigest(mission.semanticSnapshot);
      assert.deepEqual(semanticSnapshotIssues(mission.semanticSnapshot, { requireFrozen: true }), [], `${id}: synthetic frozen syntax invalid`);
      const ports = await createPorts(kind, sourceName, { state });
      const query = await ports.service.buildQueryWithSource({ state, mission, roundId: `${mission.id}:synthetic-negative:1` });
      const output = await ports.api.retrieveWithSelection(query), result = summarize(ports, query, output);
      row.counterfactuals.push({ id, synthetic: true, originalSnapshotDigest: oldSnapshot.digest, alteredSnapshotDigest: mission.semanticSnapshot.digest, ...result });
      assert.equal(output.context.items.length, 0, `${id}: specialized method survived changed semantics/spec`);
      assert.ok(output.selection.excluded.some(item => item.reason), `${id}: refusal evidence missing`);
    }
  });

await test('future-deltas-are-synthetic-only-and-single-variable',
  'The untested GELU/gated current-source optimization methods can be checked only as synthetic domain phase fixtures. Their complete guidance must identify an existing tile control, hold math/warps/rounding fixed and forbid repeat fusion. This does not establish a real optimization round or validate speedup.', async row => {
    row.counterfactuals = [];
    for (const [kind, key] of [['gelu', 'bias-gelu-column-tile-delta'], ['gate', 'silu-gate-residual-tile-delta']]) {
      const replay = replays.get(`${kind}-current`); assert.ok(replay);
      const query = clone(replay.query); query.selection.taskState.guidanceStage = 'optimization';
      const result = await domainOutput(replay, query, [key]);
      const synthetic = { ...replay, query, output: result.output, result: result.result };
      assert.deepEqual(selectedKeys(synthetic), [key]);
      const requirements = [['existing tile control', kind === 'gelu' ? /BLOCK_N/u : /BLOCK_SIZE/u], ['warps kept fixed', /warps|NUM_WARPS/u],
        ['one change only', /单|一个|一维|只/u], ['float32 preserved', /float32/u], ['refusal boundary', /拒|停止|失败|回退|不/u]];
      if (kind === 'gelu') requirements.push(['derived warp threshold coupling', /阈值|1024|256/u]);
      if (kind === 'gate') requirements.push(['explicit rounding', /舍入|round/iu], ['FMA/reassociation refusal', /FMA|重结合|重排/iu]);
      const delivered = assertFullDelivery(synthetic, key, requirements);
      const forbidden = clone(query); Object.assign(forbidden.selection.taskState, { forbiddenChanges: ['tile-shape'], scopeBasis: 'Synthetic explicit no tile edits boundary.' });
      const negative = await domainOutput(replay, forbidden, [key]);
      assert.equal(negative.output.context.items.length, 0);
      assert.ok(negative.output.selection.excluded.some(item => item.reason === 'guidance-change-scope-conflict'));
      row.counterfactuals.push({ id: `${kind}-explicit-synthetic-phase`, synthetic: true, phaseAuthority: 'domain-test-fixture-only',
        positive: result.result, delivered, forbiddenChange: negative.result });
    }
  });

await test('all-historical-and-production-inputs-remain-byte-identical',
  'Only a new dedicated recall report may be written. Original states, knowledge, protocol sources and frozen production/material/test bytes remain identical throughout this run.', async row => {
    row.checked = [];
    for (const pin of [...report.inputPins, ...report.productionPins, ...report.testPins]) {
      const raw = await readFile(path.resolve(ROOT, pin.path));
      assert.equal(raw.length, pin.bytes, `${pin.path}: byte count drift`); assert.equal(sha(raw), pin.sha256, `${pin.path}: SHA drift`);
      row.checked.push(pin.path);
    }
  });

report.finishedAt = stamp(); report.elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
report.result = { passed: report.cases.length - failures, failed: failures,
  actualRecallSoftwareAcceptancePassed: failures === 0, actualPositiveCases: 3, realUntestedCurrentNegativeCases: 2,
  actualCurrentGeluOrGateOptimizationVerified: false, actualAgentUseVerified: false,
  hardwareBenefitVerified: false, endToEndApproved: false };
const args = process.argv.slice(2);
if (args.length) {
  assert.equal(args.length, 2); assert.equal(args[0], '--output');
  const target = path.resolve(ROOT, args[1]);
  assert.ok(target.startsWith(OUTPUT_ROOT + path.sep) && target.endsWith('.json'), 'Output must be a new JSON inside pointwise-knowledge-1');
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ report: path.relative(ROOT, target), ...report.result, elapsedMs: report.elapsedMs }));
} else console.log(JSON.stringify(report, null, 2));
process.exitCode = failures ? 1 : 0;
