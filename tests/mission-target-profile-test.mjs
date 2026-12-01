// Production contracts composed without a GPU or a model. No simulated hardware verdicts.
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { normalizeMissionTargetProfile as profile, MISSION_TARGET_PROFILE_VERSION } from '../client-runtime/mission-target-profile.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { emptyExperienceStore, validateExperienceStore, formatExperienceContext } from '../client-runtime/experience-contract.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { createRoundExperienceService } from '../client-runtime/application/round-experience-service.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot } from '../client-runtime/semantic-snapshot.mjs';
import { createAgentCommands } from '../client-runtime/application/agent-commands.mjs';
import { buildCandidateGenerationPrompt } from '../client-runtime/candidate-generation/prompt.mjs';
import { targetCapabilityCatalogSnapshot, targetCapabilityAvailability } from '../client-runtime/target-capability-registry.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { roundExperienceLines } from '../tools/local-c500-tester/tui-state.mjs';
import { createMissionDraft, editMissionForm, missionFormFields, missionFieldStatus, missionFieldOptions } from '../tools/local-c500-tester/mission-form.mjs';
import { normalizeGenericMissionSpecification, genericMissionSpecExample } from '../tools/local-c500-tester/mission-spec.mjs';

const declared = profile({ architecture: 'SM86' }, ['nvidia-gpu']);
const owner = (overrides = {}) => ({ id: 'mission-new', projectId: 'project-a', goal: 'Optimize reduce_sum', operator: 'reduce_sum',
  hardware: ['nvidia-gpu'], executionMode: 'generate-only', targetProfile: declared, ...overrides });
const stateFor = (mission) => ({ activeMissionId: mission.id, activeProjectId: mission.projectId, missions: [mission], iterationStats: {}, agent: {}, benchmark: { status: 'idle' } });
// Fixed original execution facts for the trusted software verifier double.
// These do not come from the current Mission or a retrieval query.
const originalTestSpec = {
  schemaVersion: 'operator-studio.test-spec/v1',
  acceptancePolicy: { protectedProfiles: ['primary', 'small', 'boundary'], maxRegressionFraction: 0,
    successTarget: { mode: 'strict-improvement' } },
  correctness: { requestedCases: 24, requiredCategories: ['minimal', 'representative', 'boundary', 'ragged'],
    tensors: { inputs: [{ name: 'x', dtype: 'float32', shape: ['N'] }], outputs: [{ name: 'y', dtype: 'float32', shape: [] }] } },
  benchmark: { primaryProfile: 'primary', requiredProfiles: ['primary', 'small', 'boundary'], warmup: 50, repeats: 200,
    shapes: [16, 1, 17].map((N, index) => ({ name: ['primary', 'small', 'boundary'][index], dims: { N }, inputShapes: { x: [N] } })) },
};
const originalSemanticDigest = contentDigest(canonicalJson({ operator: 'reduce_sum', testSpec: originalTestSpec }));
const fixture = () => {
  let store = emptyExperienceStore(), count = 0, reads = 0, readError;
  const repository = {
    read: async () => { reads++; if (readError) throw readError; return structuredClone(store); },
    transact: async fn => { const draft = structuredClone(store), output = fn(draft);
      if (output.changed) { draft.revision++; validateExperienceStore(draft); store = draft; }
      return structuredClone(output.result); },
  };
  const api = createExperienceService({ repository, now: () => '2026-10-08T12:00:00.000Z', createId: () => `experience-${++count}` });
  const ports = { experienceService: api, timers: { setTimeout, clearTimeout }, timeoutMs: 200,
    resolveAccess: ({ mission }) => ({ projectId: mission.projectId, allowedProjectIds: [] }),
    verifyObservationEvidence: async ({ observation }) => ({ verified: true, evidence: observation.evidence,
      summary: 'Software observation fixture; not live GPU evidence.',
      scopeSource: { evidence: structuredClone(observation.evidence), packageDigest: `sha256:${observation.evidence.packageDigest}`,
        acceptance: { digest: `sha256:${observation.evidence.acceptanceDigest}`, testSpecDigest: contentDigest(canonicalJson(originalTestSpec)),
          semanticDigest: originalSemanticDigest }, testSpec: structuredClone(originalTestSpec) } }) };
  return { api, service: createRoundExperienceService(ports), ports, reads: () => reads, failRead: () => { readError = Object.assign(new Error('repository offline'), { code: 'EXPERIENCE_READ_FAILED' }); } };
};
const advice = (architecture, overrides = {}) => ({ projectId: 'project-a', title: `Advice ${architecture}`, content: `ADVICE_${architecture}`, author: 'test',
  scope: { operator: 'reduce_sum', hardware: ['nvidia-gpu'], architecture: [architecture] }, ...overrides });

test('profile is bounded, versioned and cannot claim observed hardware or capabilities', () => {
  assert.deepEqual(declared, { schemaVersion: MISSION_TARGET_PROFILE_VERSION, source: 'user-declared', hardware: 'nvidia-gpu', architecture: 'sm86' });
  assert.equal(profile(undefined, []), null);
  for (const value of [{ architecture: '' }, { architecture: 'sm86 sm90' }, { architecture: 'a'.repeat(65) },
    { architecture: 'sm86', source: 'observed' }, { architecture: 'sm86', schemaVersion: 'future' },
    { architecture: 'sm86', hardware: 'ascend-npu' }, { architecture: 'sm86', available: true }, { architecture: 'local-c550' }]) {
    assert.throws(() => profile(value, ['nvidia-gpu']), { code: 'MISSION_TARGET_PROFILE_INVALID' });
  }
  for (const hardware of [[], ['nvidia-gpu', 'C550'], ['C550'], ['local-c550'], ['local-shared-gpu']]) {
    assert.throws(() => profile({ architecture: 'sm86' }, hardware), { code: 'MISSION_TARGET_PROFILE_INVALID' });
  }
  assert.throws(() => profile(Object.defineProperty({}, 'architecture', { get() { throw Error('getter executed'); } }), ['nvidia-gpu']), { code: 'MISSION_TARGET_PROFILE_INVALID' });
  assert.equal(profile({ architecture: 'vendor-arch.v1' }, ['C550']).hardware, 'c550');
  assert.equal(targetCapabilityAvailability('ascend-npu').available, false);
  const catalog = targetCapabilityCatalogSnapshot();
  assert.equal(catalog.revision, contentDigest(canonicalJson(catalog.entries)));
  catalog.entries[0].languages.push('invented');
  assert.notDeepEqual(catalog, targetCapabilityCatalogSnapshot(), 'snapshots do not mutate the registry');
});

test('Mission create validates before mutation, restores profile and leaves observed identity absent', () => {
  const root = path.resolve('unused-profile-test');
  const domain = createMissionProjectState({ rootDir: root, workspaceDir: root, workspaceDirForMission: id => path.join(root, id), missionSourceDirFor: id => path.join(root, id, 'source') });
  const initial = { missions: [], projects: [] };
  const bytes = JSON.stringify(initial);
  assert.throws(() => domain.createMission(initial, { ...owner(), targetProfile: { architecture: 'sm86', source: 'observed' } }), { code: 'MISSION_TARGET_PROFILE_INVALID' });
  assert.equal(JSON.stringify(initial), bytes);
  const state = domain.createMission(initial, { ...owner(), implementation: 'pytorch-python', missionPaused: true }, { missionId: 'MIS_PROFILE' });
  domain.projectActiveMission(state);
  const reopened = domain.normalizeMissionState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(reopened.missions.find(item => item.id === 'MIS_PROFILE').targetProfile, declared);
  assert.equal(reopened.iterationStats.resolvedTarget, undefined);
  const normalized = normalizeGenericMissionSpecification({ ...genericMissionSpecExample, targetProfile: declared });
  assert.deepEqual(normalized.targetProfile, declared);
  assert.throws(() => normalizeGenericMissionSpecification({ ...normalized, hardware: ['ascend-npu'] }), { code: 'MISSION_TARGET_PROFILE_INVALID' });
});

test('form suggests architecture, accepts vendor identifiers, clears on target change and permits unknown', () => {
  let draft = { ...createMissionDraft(), target: 'nvidia-gpu' };
  const index = key => missionFormFields(draft).indexOf(key);
  assert.equal(missionFieldStatus(draft, 'targetArchitecture').state, 'optional');
  assert.ok(missionFieldOptions(draft, 'targetArchitecture').some(option => option.value === 'sm86'));
  draft = editMissionForm({ draft, fieldIndex: index('targetArchitecture'), input: 'sm86' }).draft;
  assert.equal(missionFieldStatus(draft, 'targetArchitecture').state, 'ok');
  draft = editMissionForm({ draft, fieldIndex: index('target'), key: { rightArrow: true } }).draft;
  assert.equal(draft.target, 'C500'); assert.equal(draft.targetArchitecture, '');
  draft = editMissionForm({ draft, fieldIndex: index('targetArchitecture'), input: 'vendor-arch' }).draft;
  assert.equal(missionFieldStatus(draft, 'targetArchitecture').state, 'ok');
  draft = editMissionForm({ draft, fieldIndex: index('targetArchitecture'), input: 'u', key: { ctrl: true } }).draft;
  assert.equal(draft.targetArchitecture, '');
  assert.equal(missionFieldStatus({ ...draft, targetArchitecture: 'sm86' }, 'targetArchitecture').state, 'error');
});

test('a new Mission retrieves prior Mission execution experience in its first prompt before any target observation', async () => {
  const f = fixture(), previous = owner({ id: 'mission-previous', executionMode: 'iterate' });
  const oldState = stateFor(previous);
  const evidence = { missionId: previous.id, candidateId: 'candidate-old', runId: 'run-old', operation: 'correctness', outcome: 'passed',
    hardware: 'nvidia-gpu', architecture: 'sm86', executionMode: 'gpu', patchDigest: 'a'.repeat(64), packageDigest: 'b'.repeat(64), environmentDigest: 'c'.repeat(64), acceptanceDigest: 'd'.repeat(64) };
  const observation = await f.service.record({ state: oldState, mission: previous, observation: { evidence } });
  assert.equal(observation.status, 'recorded');
  assert.deepEqual(observation.experience.scope.dtype, ['float32']);
  assert.deepEqual(observation.experience.scope.shape, { N: 16 });
  await f.api.create(advice('sm90'));
  await f.api.create(advice('sm86', { projectId: 'foreign-project', content: 'FOREIGN_PROJECT_SECRET' }));
  const mission = owner({ testMatrix: { testSpec: originalTestSpec } }), state = stateFor(mission);
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: { operator: 'reduce_sum', inputs: [{ name: 'x', dtype: 'float32', shape: [16] }], outputs: [{ name: 'y', dtype: 'float32', shape: [] }], math: { formula: 'y=sum(x)' }, testSpec: originalTestSpec } }));
  let prompt, submitted, launches = 0;
  const command = createAgentCommands({ roundExperience: f.service, now: () => new Date('2026-10-08T12:00:00.000Z'),
    isManagedWorkspaceRuntimeMode: () => true, resetMissionRunState: value => { value.agent = {}; },
    createWorkspaceCheckpoint: async () => ({ id: 'checkpoint' }), appendRuntimeEvent: () => {},
    agentRuntime: { describe: async () => ({ mode: 'codex-cli' }), startRun: async input => {
      submitted = input; launches++;
      prompt = buildCandidateGenerationPrompt({ mission: input.state.missions[0], goal: mission.goal, workspace: '/isolated', baseline: {}, baselineRunPy: '',
        experienceInstruction: formatExperienceContext(input.experienceContext, { projectId: mission.projectId, missionId: mission.id, roundId: input.experienceContext.roundId }) });
      input.state.agent = { runId: 'captured-provider-input', status: 'running' };
      return { handled: true, state: input.state };
    } } }).runs;
  // The production plan is async and freezes generation admission before prepare.
  const intent = await command.plan({ state });
  assert.equal(intent.generationAdmission.semanticSnapshot.missionId, mission.id);
  assert.equal(intent.generationAdmission.semanticSnapshot.digest, mission.semanticSnapshot.digest);
  assert.equal(intent.generationAdmission.semanticSnapshot.status, 'frozen');
  const prepared = await command.prepare({ state, body: { workspace: '/isolated' }, intent, recordIntent: async () => {}, runEffect: effect => effect() });
  assert.equal(launches, 1);
  assert.equal(submitted.state.iterationStats.resolvedTarget, undefined);
  assert.deepEqual(submitted.experienceContext.items.map(item => item.id), [observation.experience.id]);
  assert.match(prompt, /mission-previous/); assert.match(prompt, /sm86/); assert.match(prompt, /user-declared optimization intent/);
  assert.doesNotMatch(prompt, /ADVICE_sm90|FOREIGN_PROJECT_SECRET/);
  const persisted = structuredClone(state); command.apply(persisted, prepared.payload);
  const selected = persisted.iterationStats.roundExperienceSelection;
  assert.equal(selected.targetAttribution.targetBasis, 'configured');
  assert.deepEqual(selected.targetAttribution.target, { hardware: ['nvidia-gpu'], architecture: ['sm86'] });
  assert.deepEqual(selected.targetAttribution.capabilityCatalog, targetCapabilityCatalogSnapshot());
  const restored = JSON.parse(JSON.stringify(persisted)), frozen = JSON.stringify(restored.iterationStats.roundExperienceSelection), budget = JSON.stringify(restored.iterationStats.roundBudget);
  await f.api.create(advice('sm86', { content: 'LATER_ADVICE' }));
  const reads = f.reads();
  restored.iterationStats.resolvedTarget = { missionId: mission.id, hardware: ['nvidia-gpu'], architecture: ['sm86'] };
  const same = await f.service.prepare({ state: restored, mission, roundId: selected.roundId });
  assert.equal(f.reads(), reads); assert.equal(JSON.stringify(restored.iterationStats.roundExperienceSelection), frozen);
  assert.equal(JSON.stringify(restored.iterationStats.roundBudget), budget);
  assert.doesNotMatch(JSON.stringify(same), /LATER_ADVICE/);
  assert.match(roundExperienceLines({ state: restored, mission }).join('\n'), /用户声明.*未经实测确认/);
  assert.match(roundExperienceLines({ state: restored, mission }).join('\n'), /能力目录版本/);
});

test('unknown, unmatched and failed reads remain distinct and architecture matching stays strict', async () => {
  const f = fixture(); await f.api.create(advice('sm86'));
  const unknownMission = owner({ targetProfile: undefined }), unknown = stateFor(unknownMission);
  unknown.iterationStats.resolvedTarget = { missionId: 'foreign-mission', hardware: ['nvidia-gpu'], architecture: ['sm86'] };
  const context = await f.service.prepare({ state: unknown, mission: unknownMission, roundId: 'unknown-round' });
  assert.equal(context.items.length, 0); assert.equal(context.scope.architecture, undefined);
  assert.equal(unknown.iterationStats.roundExperienceSelection.excluded[0].reason, 'scope');
  assert.match(roundExperienceLines({ state: unknown, mission: unknownMission })[0], /目标架构未知/);
  const other = owner({ targetProfile: profile({ architecture: 'sm90' }, ['nvidia-gpu']) }), unmatched = stateFor(other);
  await f.service.prepare({ state: unmatched, mission: other, roundId: 'known-round' });
  assert.match(roundExperienceLines({ state: unmatched, mission: other })[0], /没有适用经验/);
  const failed = stateFor(owner()); f.failRead();
  await assert.rejects(f.service.prepare({ state: failed, mission: failed.missions[0], roundId: 'failed-round' }), { code: 'EXPERIENCE_READ_FAILED' });
  assert.match(roundExperienceLines({ state: failed, mission: failed.missions[0] })[0], /读取失败/);
});

test('observed identity wins, conflicts persist as failures, and frozen attribution cannot be relabelled', async () => {
  const f = fixture(), mission = owner(), state = stateFor(mission);
  state.iterationStats.resolvedTarget = { missionId: mission.id, hardware: ['nvidia-gpu'], architecture: ['sm90'] };
  const observed = structuredClone(state.iterationStats.resolvedTarget);
  await assert.rejects(f.service.prepare({ state, mission, roundId: 'conflict-round' }), { code: 'ROUND_EXPERIENCE_TARGET_CONFLICT' });
  assert.deepEqual(state.iterationStats.resolvedTarget, observed); assert.equal(f.reads(), 0);
  assert.match(roundExperienceLines({ state, mission })[0], /读取失败.*ROUND_EXPERIENCE_TARGET_CONFLICT/);
  state.iterationStats.resolvedTarget.architecture = ['sm86'];
  await f.service.prepare({ state, mission, roundId: 'observed-round' });
  assert.equal(state.iterationStats.roundExperienceSelection.targetAttribution.targetBasis, 'observed');
  await assert.rejects(f.service.prepare({ state, mission, roundId: 'observed-round', scope: { architecture: ['sm90'] } }), { code: 'ROUND_EXPERIENCE_TARGET_INVALID' });
  const altered = structuredClone(state);
  altered.iterationStats.roundExperienceSelection.targetAttribution.target.architecture = ['sm90'];
  await assert.rejects(f.service.prepare({ state: altered, mission, roundId: 'observed-round' }), { code: 'ROUND_EXPERIENCE_SELECTION_CONFLICT' });
  const tamperedCatalog = structuredClone(state);
  tamperedCatalog.iterationStats.roundExperienceSelection.targetAttribution.capabilityCatalog.entries[0].languages.push('invented');
  await assert.rejects(f.service.prepare({ state: tamperedCatalog, mission, roundId: 'observed-round' }), { code: 'ROUND_EXPERIENCE_SELECTION_CONFLICT' });
  const undeclared = owner({ targetProfile: undefined }), legacy = stateFor(undeclared);
  await f.service.prepare({ state: legacy, mission: undeclared, roundId: 'legacy-round' });
  await assert.rejects(f.service.prepare({ state: legacy, mission, roundId: 'legacy-round' }), { code: 'ROUND_EXPERIENCE_CONTEXT_CONFLICT' });
});
