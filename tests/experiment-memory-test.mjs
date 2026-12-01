// Real repository, round retrieval, Runtime prompt preparation and trace reporting.
// Provider replies are fixtures: no paid model, CLI or GPU execution is claimed.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';
import { bindMissionExperiment, assertMissionExperiment, summarizeExperimentMemory } from '../client-runtime/experiment-memory.mjs';
import { projectTraceRecords } from '../client-runtime/iteration-trace.mjs';
import { buildIterationEvaluation, renderIterationEvaluationMarkdown } from '../client-runtime/iteration-evaluation.mjs';
import { ROUND_FACTS_SCHEMA_VERSION } from '../client-runtime/mission-project-state.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';

const execFileAsync = promisify(execFile);
const root = await mkdtemp(path.join(os.tmpdir(), 'operator-experiment-memory-'));
process.env.OPERATOR_RUNTIME_DIR = path.join(root, 'runtime');
process.env.OPERATOR_DATA_DIR = path.join(root, 'data');
const { createAgentRuntime } = await import('../client-runtime/agent-runtime.mjs');
const { createExperienceRepository } = await import('../client-runtime/experience-repository.mjs');
const { createExperienceService } = await import('../client-runtime/application/experience-service.mjs');
const { createRoundExperienceService } = await import('../client-runtime/application/round-experience-service.mjs');
const isolationFor = (condition = 'local-only', memoryMode) => ({
  experimentId: 'storage-one', manifestDigest: 'a'.repeat(64), snapshotDigest: 'b'.repeat(64),
  sourceDigest: 'c'.repeat(64), configurationDigest: 'd'.repeat(64), condition, memoryMode,
  initialRepositoryRevision: 0, initialRecordCount: 0, agentPolicy: 'explicit-context-only',
});
const missionFor = (id = 'mission-one') => ({ id, projectId: 'project-one', title: 'Memory audit',
  experiment: { id: `experiment-${id}` }, goal: 'optimize affine', operator: 'affine', hardware: ['nvidia-gpu'] });
const empty = { revision: 0, records: [] };
const bind = (mission, isolation, previous = [], repository = empty) => {
  mission.experiment = bindMissionExperiment({ mission, isolation, state: { missions: [...previous, mission] }, repository });
  return mission;
};
const conflict = { code: 'EXPERIMENT_MEMORY_CONFLICT' };

try {
  const isolated = bind(missionFor(), isolationFor());
  assert.equal(isolated.experiment.memory.memberIndex, 1);
  assert.equal(isolated.experiment.memory.initialRecordCount, 0);
  assertMissionExperiment({ mission: isolated, isolation: isolationFor() });
  assert.throws(() => bind(missionFor('second'), isolationFor(), [isolated]), conflict);
  assert.throws(() => bind(missionFor(), isolationFor(), [], { revision: 1, records: [{}] }), conflict);
  assert.throws(() => bind({ ...missionFor(), experiment: { id: 'x', condition: 'facts-only' } }, isolationFor()), conflict);
  assert.throws(() => bind({ ...missionFor(), experiment: { id: 'x', manifestDigest: `sha256:${'e'.repeat(64)}` } }, isolationFor()), conflict);
  assert.throws(() => assertMissionExperiment({ mission: isolated }), conflict);
  assert.throws(() => assertMissionExperiment({ mission: isolated, isolation: { ...isolationFor(), snapshotDigest: 'f'.repeat(64) } }), conflict);
  assertMissionExperiment({ mission: missionFor() }); // ordinary legacy deployment

  const chain = isolationFor('local-only', 'continuous-chain');
  const first = bind(missionFor('chain-first'), chain);
  const second = bind(missionFor('chain-second'), chain, [first], { revision: 1, records: [{}] });
  assert.equal(second.experiment.memory.previousMissionId, first.id);
  assert.equal(second.experiment.memory.memberIndex, 2);
  assert.equal(second.experiment.memory.repositoryRevisionAtCreation, 1);
  assert.equal(summarizeExperimentMemory({ experiment: second.experiment, generations: [] }).independentMemoryScope, false);
  assert.throws(() => bind({ ...missionFor('foreign'), projectId: 'foreign' }, chain, [first]), conflict);
  assert.throws(() => bind(missionFor(), isolationFor('facts-only', 'continuous-chain')), conflict);
  console.log('PASS trusted binding, independent-store reuse/pre-run learning refusal and separate authorized accumulation chain');

  for (const condition of ['local-only', 'facts-only']) {
    const isolation = isolationFor(condition);
    const repository = createExperienceRepository({ rootDir: path.join(root, condition, 'experiences') });
    const service = createExperienceService({ repository, createId: () => `guidance-${condition}`, now: () => new Date().toISOString() });
    const mission = bind(missionFor(), isolation, [], await repository.read());
    const roundService = createRoundExperienceService({ experienceService: service, experienceCondition: condition,
      resolveAccess: () => ({ projectId: mission.projectId, allowedProjectIds: [] }),
      verifyObservationEvidence: async () => ({ verified: false }), timers: { setTimeout, clearTimeout } });
    const workspace = path.join(root, condition, 'workspace');
    const bridgeDir = path.join(root, condition, 'bridge');
    await mkdir(workspace, { recursive: true });
    const audits = [];
    const startingSource = 'def run(inputs):\n    return inputs\n';
    const runtime = createAgentRuntime({ mode: 'claude-code', experimentIsolation: isolation, bridgeDir,
      claudeClient: { describe: async () => ({ installed: true, loggedIn: true }), start: async input => {
        // Read inside the send port to verify audit ordering and the exact prompt.
        const audit = JSON.parse(await readFile(path.join(bridgeDir, 'prompt-audits', `${input.runId}.json`), 'utf8'));
        assert.equal(audit.prompt, input.goal);
        const origin = input.candidateTools.sections.evidence.workspaceStart;
        if (audits.length === 0) {
          // Initial construction still accepts explicit unknown source/HEAD.
          assert.equal(input.candidateTools.sections.evidence.workspaceStart.status, 'unknown');
          assert.equal(input.candidateTools.sections.evidence.workspaceStart.patchDigest, null);
          assert.equal(input.candidateTools.sections.evidence.workspaceStart.captureCode, 'WORKSPACE_START_PATCH_UNAVAILABLE');
          assert.equal(origin.experimentStart.mode, 'initial');
          assert.equal(origin.experimentStart.sourceObservation, null);
        } else {
          // Later construction has real source, but no complete correctness
          // or paired measurement receipt qualifies it as a controlled parent.
          assert.equal(origin.patchDigest, contentDigest(''));
          assert.equal(origin.captureCode, null);
          assert.equal(origin.experimentStart.mode, 'initial');
          assert.deepEqual(origin.experimentStart.parent, {
            status: 'unavailable', reason: 'no_qualified_measured_parent_declared',
          });
          assert.equal(input.candidateTools.planningContext.requireValidatedPlan, true);
          const observation = origin.experimentStart.sourceObservation;
          assert.equal(observation.status, 'observed');
          assert.deepEqual(observation.binding, { missionId: mission.id, projectId: mission.projectId,
            candidateDigest: contentDigest(''), sourceRunId: input.runId });
          assert.deepEqual(observation.files.map(({ path, sourceDigest, bytes }) => ({ path, sourceDigest, bytes })),
            [{ path: 'run.py', sourceDigest: contentDigest(startingSource), bytes: Buffer.byteLength(startingSource) }]);
          assert.equal(observation.sourceSetDigest, contentDigest(canonicalJson([
            { path: 'run.py', sourceDigest: contentDigest(startingSource) }])));
          assert.equal(await readFile(path.join(workspace, 'run.py'), 'utf8'), startingSource);
        }
        assert.equal(audit.memoryUse.condition, condition);
        assert.deepEqual(audit.memoryUse.binding, mission.experiment.memory);
        audits.push(audit);
        return { runId: input.runId, startedAt: new Date().toISOString(), workspace };
      } } });
    const state = { activeMissionId: mission.id, missions: [mission], iterationStats: {}, runHistory: [] };
    const firstRound = `${mission.id}:round:1`;
    ensureRoundBudgetStarted(state);
    const context1 = await roundService.prepare({ state, mission, roundId: firstRound });
    assert.equal(context1.items.length, 0);
    await runtime.startRun({ state, mission, goal: mission.goal, workspace, experienceContext: context1, roundId: firstRound });
    assert.deepEqual(state.agent.promptAudit.memoryUse.selected, []);

    // Preserve the empty first start; only now construct a real executable
    // starting point and HEAD for the subsequent unqualified reconstruction.
    await writeFile(path.join(workspace, 'run.py'), startingSource);
    const hooks = path.join(root, condition, 'empty-test-hooks');
    await mkdir(hooks, { recursive: true });
    const git = args => execFileAsync('git', args, { cwd: workspace, timeout: 15000, maxBuffer: 128 * 1024 });
    await git(['init']);
    await git(['config', 'user.name', 'Experiment Memory Test']);
    await git(['config', 'user.email', 'experiment-memory@test.invalid']);
    await git(['add', 'run.py']);
    await git(['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=' + hooks, 'commit', '-m', 'construction source']);
    assert.match((await git(['rev-parse', 'HEAD'])).stdout.trim(), /^[a-f0-9]{40,64}$/);
    assert.equal((await git(['diff', '--no-ext-diff', 'HEAD'])).stdout, '');

    // Simulates an observed post-round write through the real experience service.
    // This is human guidance, not fabricated live-hardware observation evidence.
    await service.create({ projectId: mission.projectId, visibility: 'project', title: 'Tail guidance',
      content: 'Keep the tail mask when vectorizing.', author: 'test', scope: { operator: 'affine' } });
    const priorRun = structuredClone(state.agent);
    state.runHistory = [{ ...priorRun, status: 'completed' }];
    state.agent = { status: 'idle' };
    state.iterationStats = { round: 1 };
    const roundId = `${mission.id}:round:2`;
    ensureRoundBudgetStarted(state);
    const context2 = await roundService.prepare({ state, mission, roundId });
    const facts = { schemaVersion: ROUND_FACTS_SCHEMA_VERSION,
      target: { missionId: mission.id, projectId: mission.projectId, roundId },
      previous: { missionId: mission.id, projectId: mission.projectId, roundId: firstRound, runId: priorRun.runId },
      failure: { classification: 'fixture-correctness', message: 'Tail values differed.' } };
    state.iterationStats.roundFacts = facts;
    const ready = structuredClone(state);
    await runtime.startRun({ state, mission, goal: mission.goal, workspace, experienceContext: context2, roundId });
    const current = audits.at(-1);
    assert.equal(audits.length, 2);
    assert.equal(current.memoryUse.selected.length, condition === 'local-only' ? 1 : 0);
    assert.equal(current.memoryUse.repositoryRevision, 1);
    assert.deepEqual(current.memoryUse.roundFacts, { required: true, present: true, digest: current.memoryUse.roundFacts.digest });
    // The bound multi-round history is additive. Check the actual transmitted
    // JSON rather than requiring the old object's closing brace to remain a
    // contiguous substring after another property is added.
    const block = current.prompt.match(/----- BEGIN MISSION ITERATION CONTEXT -----\n([\s\S]*?)\n----- END MISSION ITERATION CONTEXT -----/);
    assert.ok(block, 'facts-only never removes the mandatory feedback block');
    const transmittedFacts = JSON.parse(block[1]);
    const { history, ...mandatoryFacts } = transmittedFacts;
    assert.deepEqual(mandatoryFacts, facts, 'every original mandatory fact must survive unchanged');
    assert.deepEqual(state.iterationStats.roundFacts, facts, 'prompt projection cannot rewrite frozen feedback');
    assert.deepEqual(transmittedFacts, current.roundFacts, 'the audit must contain the exact feedback sent to the provider');
    assert.equal(current.memoryUse.roundFacts.digest, contentDigest(canonicalJson(transmittedFacts)));
    assert.equal(history.rounds[0].previous.runId, priorRun.runId);
    assert.deepEqual(history.rounds[0].failure, facts.failure, 'facts-only retains the same failure in bound history');
    assert.equal(current.prompt.includes('Keep the tail mask when vectorizing.'), condition === 'local-only');

    // Audit survives ordinary projection and JSON export/rebuild, without reading
    // mutable prompt files or borrowing an unrelated current selection.
    const snapshot = { missions: [{ ...mission, agent: state.agent, runHistory: state.runHistory }] };
    const records = JSON.parse(JSON.stringify(projectTraceRecords(snapshot)));
    const report = buildIterationEvaluation({ missionId: mission.id, records, source: {} });
    assert.equal(report.memory.preparedConsistentRuns, 2);
    assert.equal(report.memory.unknownRuns, 0);
    assert.equal(report.memory.conflictingRuns, 0);
    assert.equal(report.memory.independentMemoryScope, true);
    assert.match(renderIterationEvaluationMarkdown(report), /发送前经验审计一致：2/);
    assert.deepEqual(buildIterationEvaluation({ missionId: mission.id, records: records.toReversed(), source: {} }), report);
    const mismatched = structuredClone(state.agent);
    mismatched.promptAudit.memoryUse.binding.manifestDigest = 'foreign';
    assert.equal(summarizeExperimentMemory({ experiment: mission.experiment, generations: [mismatched] }).conflictingRuns, 1);
    assert.equal(summarizeExperimentMemory({ experiment: mission.experiment, generations: [{ runId: 'legacy' }] }).unknownRuns, 1);
    for (const mutate of [
      value => { delete value.iterationStats.roundFacts; },
      value => { value.iterationStats.roundFacts.target.missionId = 'foreign'; },
      value => { value.iterationStats.roundExperienceSelection.experienceCondition = 'local-and-wiki'; },
      value => { value.iterationStats.roundExperienceSelection.repositoryRevision++; },
    ]) {
      const broken = structuredClone(ready); mutate(broken);
      await assert.rejects(runtime.startRun({ state: broken, mission, goal: mission.goal, workspace, experienceContext: context2, roundId }), conflict);
      assert.equal(audits.length, 2, 'bad identity/feedback must fail before provider send');
    }
    console.log(`PASS ${condition}: real round retrieval, exact pre-send audit, mandatory feedback, trace/export and refusal before provider effects`);
  }
} finally {
  assert.ok(path.resolve(root).startsWith(path.join(os.tmpdir(), 'operator-experiment-memory-')));
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
