// P3 §8.3 / §8.4：旁路材料的身份与适用性。
//
// 覆盖三件事：
//   1. 身份字段在材料产生时记录、在选择前用同一个函数重算比对（纯函数）；
//   2. 语义/测试契约/target/所引用工件已经变化时，材料不再进入本轮，
//      但**保留在账本里**并写明原因；
//   3. 已判定的材料（discarded）不因为下一个 tick 又变成「可注入」。
import assert from 'node:assert/strict';
import {
  advanceIteration,
  buildInjectionIdentity,
  compareInjectionIdentity,
  INJECTION_APPLICABILITY,
  RESEARCH_DELIVERY_STAGES,
} from '../client-runtime/iteration-loop.mjs';

// ---- 1. 身份记录：只记录当时真实观测到的事实 ----
const mission = {
  id: 'MIS_APP',
  projectId: 'P1',
  title: 'applicability mission',
  goal: 'g',
  hardware: ['C500'],
  implementation: { id: 'triton' },
  testMatrix: { environments: ['C500'], testSpec: { schemaVersion: 'operator-studio.test-spec/v1', correctness: { requestedCases: 24 } } },
  semanticSnapshot: { status: 'frozen', digest: 'sha256:semantic-v1' },
};
const stateWith = (overrides = {}) => ({
  activeMissionId: mission.id,
  activeProjectId: 'P1',
  missions: [mission],
  ...overrides,
});
const note = { id: 'note_a', researchRunId: 'codex_research_a', missionId: mission.id, roundId: 'RB-7' };

const recorded = buildInjectionIdentity({ mission, state: stateWith(), note });
assert.equal(recorded.projectId, 'P1');
assert.equal(recorded.missionId, mission.id);
assert.equal(recorded.originRoundId, 'RB-7', 'the round where the material was produced is part of its identity');
assert.equal(recorded.semanticDigest, 'sha256:semantic-v1');
assert.match(recorded.testSpecDigest, /^sha256:[0-9a-f]{64}$/, 'the test contract is recorded as a digest, not a copy');
assert.equal(recorded.acceptanceDigest, null, 'an acceptance digest is recorded only when the platform really has one');
assert.deepEqual(recorded.target.environments, ['C500']);
assert.equal(recorded.target.language, 'triton');
assert.equal(recorded.target.architecture, null, 'nothing was observed about the device, so it stays unknown');
assert.equal(recorded.applicability, INJECTION_APPLICABILITY.TASK_SEMANTICS);
assert.equal(recorded.baseArtifactDigest, null, 'a material that does not name an artifact must not be given one');

// exact_artifact 只由生产者声明建立：声明的 base 摘要就是这份材料在谈哪个工件。
const artifactNote = { ...note, baseArtifactDigest: 'sha256:artifact-a' };
const artifactIdentity = buildInjectionIdentity({ mission, state: stateWith(), note: artifactNote });
assert.equal(artifactIdentity.applicability, INJECTION_APPLICABILITY.EXACT_ARTIFACT);
assert.equal(artifactIdentity.baseArtifactDigest, 'sha256:artifact-a');

// 观测到的目标事实（上一轮 benchmark 的探针）会被记录；没有观测就保持 null。
const observedIdentity = buildInjectionIdentity({
  mission,
  state: stateWith({ benchmark: { result: { environment: { device: 'NVIDIA GeForce RTX 3060', architecture: 'sm86', targetProbe: { torchVersion: '2.6.0+cu124', cudaVersion: '12.4' } } } } }),
  note,
});
assert.equal(observedIdentity.target.architecture, 'sm86');
assert.equal(observedIdentity.target.torchVersion, '2.6.0+cu124');

// ---- 2. 比对：只在两侧都声明时判分歧 ----
const currentIdentity = buildInjectionIdentity({ mission, state: stateWith() });
assert.equal(compareInjectionIdentity(recorded, currentIdentity).ok, true, 'the same mission/contract/target compares clean');
const divergent = (patch) => compareInjectionIdentity(recorded, { ...currentIdentity, ...patch });
assert.deepEqual(divergent({ semanticDigest: 'sha256:semantic-v2' }).divergences, ['semantics_changed']);
assert.deepEqual(divergent({ testSpecDigest: 'sha256:test-spec-v2' }).divergences, ['test_spec_changed']);
assert.deepEqual(divergent({ missionId: 'MIS_OTHER' }).divergences, ['other_mission']);
assert.deepEqual(divergent({ projectId: 'P2' }).divergences, ['other_project']);
assert.deepEqual(divergent({ target: { ...currentIdentity.target, environments: ['C550'] } }).divergences, ['target_mismatch']);
assert.equal(divergent({ target: { ...currentIdentity.target, architecture: 'sm90' } }).ok, true, 'nothing was ever observed about the device, so it cannot be a mismatch');
// 两侧都声明过架构时，漂移就是要拦的事实（例如换了机器/驱动）。
const currentObserved = buildInjectionIdentity({
  mission,
  state: stateWith({ benchmark: { result: { environment: { device: 'NVIDIA GeForce RTX 3060', architecture: 'sm90', targetProbe: { torchVersion: '2.6.0+cu124', cudaVersion: '12.4' } } } } }),
});
assert.deepEqual(compareInjectionIdentity(observedIdentity, currentObserved).divergences, ['target_mismatch']);
// 未知不补假值：一侧没有声明时既不算通过也不算失效，只是核对不出结论。
assert.equal(compareInjectionIdentity(recorded, { ...currentIdentity, semanticDigest: null }).ok, true, 'a missing current digest is not a divergence');
assert.equal(compareInjectionIdentity(null, currentIdentity).checked, false, 'a legacy material without identity is not rejected by a comparison that never ran');
// exact_artifact：base 变了（或核对不出来）就不能当成当前版本结论。
const exactDivergence = (patch) => compareInjectionIdentity(artifactIdentity, { ...currentIdentity, ...patch });
assert.deepEqual(exactDivergence({ currentArtifactDigest: 'sha256:artifact-b' }).divergences, ['stale_artifact_reference']);
assert.deepEqual(exactDivergence({ currentArtifactDigest: null }).divergences, ['artifact_reference_unverifiable']);
assert.equal(exactDivergence({ currentArtifactDigest: 'sha256:artifact-a' }).ok, true, 'the same artifact the material is about still applies');
// task_semantics 材料不受工件更换影响：它谈的是任务语义，不是那一版实现。
assert.equal(compareInjectionIdentity(recorded, { ...currentIdentity, currentArtifactDigest: 'sha256:artifact-b' }).ok, true);

// ---- 3. 编排：适用性变化时不注入，但材料保留并留下原因 ----
const advisory = { schemaVersion: 'operator-studio.research-advisory/v1', advisoryId: 'adv.note_a', noteId: 'note_a', researchRunId: 'codex_research_a', missionId: mission.id, roundId: null, trigger: null, phase: 'advisory', value: 'medium', reasonCode: 'novel', provenance: 'machine-research', verified: false, items: [{ problem: 'p', hypothesis: 'h', nextChange: 'n' }], digest: 'sha256:advisory-material' };
const injectionState = ({ identity = recorded, stage = RESEARCH_DELIVERY_STAGES.AVAILABLE } = {}) => ({
  activeMissionId: mission.id,
  activeProjectId: 'P1',
  missions: [mission],
  stage: 'diagnosis',
  agent: { status: 'idle' },
  researchAgent: { status: 'completed' },
  auditEvents: [],
  runtimeEvents: [],
  failureRecords: [],
  candidateEvaluations: [],
  currentBest: { value: '—' },
  baseline: { status: 'complete' },
  benchmark: { status: 'idle' },
  iterationStats: {
    round: 1, consecutiveNoAdopt: 0, lastCountedRunId: null, lastResearchRunId: 'codex_research_a', researchRounds: 1,
    pendingInjection: {
      noteId: note.id, researchRunId: 'codex_research_a', missionId: mission.id, digest: advisory.digest,
      direction: '调研', briefing: '简报', advisory, value: 'medium', reasonCode: 'novel',
      stage, availableAt: new Date().toISOString(), selectedAt: null, submittedAt: null, delivery: null,
      identity,
    },
    loopStatus: 'running', loopStatusReason: null, loopStartedAt: null,
  },
});
const deps = (onStart) => ({
  startResearch: async ({ state }) => state,
  cancelResearch: async ({ state }) => ({ state }),
  researchDirForMission: () => '.',
  acquireSources: async () => ({ sources: [], failures: [] }),
  startBaseline: async ({ state }) => state,
  startMainRound: async ({ state }) => { onStart(); return state; },
});

// 语义变了：不注入，材料保留并写明原因。
const staleState = injectionState();
staleState.missions = [{ ...mission, semanticSnapshot: { status: 'frozen', digest: 'sha256:semantic-v2' } }];
let staleStarts = 0;
const stale = await advanceIteration(staleState, deps(() => { staleStarts += 1; }));
assert.equal(staleStarts, 0, 'a material that no longer applies must not start a round');
assert.equal(stale.action, 'research_discarded');
assert.equal(stale.state.iterationStats.pendingInjection.stage, RESEARCH_DELIVERY_STAGES.DISCARDED);
assert.equal(stale.state.iterationStats.pendingInjection.discardReason, 'semantics_changed');
assert.equal(stale.state.iterationStats.pendingInjection.noteId, note.id, 'the material itself is kept, with its identity');
assert.equal(stale.state.iterationStats.pendingInjection.digest, advisory.digest);
assert.ok(stale.state.runtimeEvents.some((event) => event.type === 'research.advisory_not_applicable' && event.payload?.reason === 'semantics_changed'));

// 已判定的材料保持判定：下一个 tick 不得把它重新选中注入。
// 这必须用一条**适用性检查重算不出来**的丢弃原因来验证（例如「同一轮已启动」）：
// 若用 semantics_changed 这种原因，适用性检查本身就会再拦一次，于是无论有没有
// 这条结论都测不出「已判定保持判定」——前面的 stale 用例已经覆盖了那一条路径。
let revivedStarts = 0;
const discardedElsewhere = injectionState({ stage: RESEARCH_DELIVERY_STAGES.DISCARDED });
discardedElsewhere.iterationStats.pendingInjection.discardReason = 'same_round_already_started';
const revived = await advanceIteration(discardedElsewhere, deps(() => { revivedStarts += 1; }));
assert.equal(revivedStarts, 0, 'a material already decided against must not start a round on the next tick');
assert.equal(revived.action, 'research_discarded');
assert.equal(revived.state.iterationStats.pendingInjection.discardReason, 'same_round_already_started', 'the recorded reason is not overwritten by a later conclusion');
assert.equal(revived.state.iterationStats.pendingInjection.stage, RESEARCH_DELIVERY_STAGES.DISCARDED);
assert.equal(revived.state.iterationStats.pendingInjection.noteId, note.id, 'the material stays in the ledger');
// 上一次 tick 因为语义变化被丢弃的材料，同样不能复活。
let staleRevivedStarts = 0;
const staleRevived = await advanceIteration(stale.state, deps(() => { staleRevivedStarts += 1; }));
assert.equal(staleRevivedStarts, 0, 'a discarded material must not be revived by the next tick');
assert.equal(staleRevived.state.iterationStats.pendingInjection.discardReason, 'semantics_changed', 'the recorded reason survives');

// 未提交的材料被新材料替换时留下原因，而不是凭空消失。
const supersededState = injectionState();
supersededState.researchNotes = [{
  id: 'note_b', runId: 'codex_research_b', researchRunId: 'codex_research_b', missionId: mission.id,
  direction: '调研 async dispatch', summary: 'async dispatch 导致 correctness boundary mismatch',
  findings: [], suggestedDirections: [], sources: [],
}];
supersededState.failureRecords = [{ id: 'fail.1', title: 'async dispatch', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: '数值偏差' }];
supersededState.researchAgent = { status: 'completed', runId: 'codex_research_b', runtimeKind: 'codex-cli' };
const superseded = await advanceIteration(supersededState, deps(() => {}));
assert.equal(superseded.action, 'research_available');
assert.equal(superseded.state.iterationStats.pendingInjection.noteId, 'note_b', 'the newer material replaces the older one');
assert.equal(superseded.state.iterationStats.discardedInjection.noteId, note.id, 'the replaced material is recorded, not dropped');
assert.equal(superseded.state.iterationStats.discardedInjection.reason, 'superseded_by_newer_material');
assert.equal(superseded.state.iterationStats.discardedInjection.digest, advisory.digest);
assert.ok(superseded.state.runtimeEvents.some((event) => event.type === 'research.advisory_superseded' && event.payload?.noteId === note.id));
// 新材料带着自己的身份记录进入账本（身份不是从上一份材料继承的）。
assert.equal(superseded.state.iterationStats.pendingInjection.identity.missionId, mission.id);
assert.match(superseded.state.iterationStats.pendingInjection.identity.testSpecDigest, /^sha256:[0-9a-f]{64}$/);

// 身份一致时照常交付：适用性检查不得拦下正常材料。
const okState = injectionState();
let okStarts = 0;
const delivered = await advanceIteration(okState, {
  ...deps(() => { okStarts += 1; }),
  startMainRound: async ({ state: inner }) => { okStarts += 1; inner.agent = { ...inner.agent, runId: 'codex_MAIN_RB8', roundId: 'RB-8', researchAdvisory: { digest: advisory.digest } }; return inner; },
});
assert.equal(okStarts, 1, 'an applicable material still starts its round');
assert.equal(delivered.state.iterationStats.pendingInjection, null);

console.log('[injection-applicability] material identity is recorded, re-checked before injection, and a discarded material stays discarded');
