import assert from 'node:assert/strict';
import { observeCandidateSource, pythonCommentFeature } from '../client-runtime/candidate-generation/source-observation.mjs';
import { finalizeCandidateAdmission } from '../client-runtime/candidate-generation/admission.mjs';
import { buildBoundIterationHistory } from '../client-runtime/candidate-generation/history.mjs';
import { selectRoundFactsForPrompt } from '../client-runtime/mission-project-state.mjs';
import { buildCandidateGenerationPrompt } from '../client-runtime/candidate-generation/prompt.mjs';

const mission = { id: 'MIS_HISTORY', projectId: 'PRJ_HISTORY', implementation: null };
const provider = { slug: 'test', name: 'Test' };
const candidate = index => ({ id: `candidate-${index}`, patchDigest: `sha256:${String(index).padStart(64, '0')}`, sourceRunId: `generation-${index}`, files: 'run.py' });
const code = (n, comment = '') => `# ${comment}\n_TUNE = {\n    (512, 512, 512): (64, ${n}, 32, 8, 4),\n}\ndef run(inputs):\n    label = '# literal, not comment'\n    return inputs\n`;
const observed = (index, source) => observeCandidateSource({ mission, candidate: candidate(index), sourceFiles: { 'run.py': source }, requiredFiles: ['run.py'] });
const admitted = (index, source, runHistory = []) => finalizeCandidateAdmission({
  admission: { candidateValidation: { passed: true }, verifiedCandidates: [candidate(index)] }, mission,
  entryContent: source, workspaceFiles: ['run.py'], sourceFiles: { 'run.py': source }, runHistory, round: index - 1, provider,
});
const first = admitted(1, code(64, 'first'));
const observation = first.verifiedCandidates[0].sourceObservation;
assert.equal(observation.status, 'observed');
const prior = { runId: 'generation-1', candidateDigest: candidate(1).patchDigest, candidateSourceRunId: 'generation-1',
  candidateSummary: { sourceObservation: observation }, benchmark: { status: 'complete' } };
const duplicate = admitted(3, code(64, 'different explanation\n# several more comment lines'), [prior]);
assert.equal(duplicate.candidateValidation.passed, false);
assert.equal(duplicate.candidateValidation.repeatEvidence, 'source_lexical_feature');
assert.equal(duplicate.verifiedCandidates.length, 0);
assert.equal(admitted(4, code(32), [prior]).candidateValidation.passed, true);
const noObservation = { ...prior, benchmark: { experimentBrief: { nextAction: 'retest_same_candidate' } } };
assert.equal(admitted(3, code(64, 'retest'), [noObservation]).candidateValidation.passed, true);
assert.equal(admitted(3, code(64, 'third try'), [noObservation, { ...noObservation, runId: 'generation-2' }]).candidateValidation.passed, false);
assert.equal(admitted(3, code(64), [{ ...prior, candidateSummary: null }]).candidateValidation.passed, true, 'old records without source features remain unknown');
const foreign = structuredClone(prior); foreign.candidateSummary.sourceObservation.binding.missionId = 'OTHER';
assert.equal(admitted(3, code(64), [foreign]).candidateValidation.passed, true);
assert.notEqual(pythonCommentFeature("x='# first'\n"), pythonCommentFeature("x='# second'\n"));
assert.notEqual(pythonCommentFeature('x="""\n# first\n"""\n'), pythonCommentFeature('x="""\n# second\n"""\n'));
assert.notEqual(pythonCommentFeature('if a:\n    x=1\n'), pythonCommentFeature('if a:\n x=1\n'));
assert.notEqual(pythonCommentFeature('# coding: utf-8\nx=1\n'), pythonCommentFeature('# coding: latin-1\nx=1\n'));
assert.equal(pythonCommentFeature(`x=f'{value["#"]}'\n`), null, 'ambiguous nested f-string syntax falls back to bytes');
assert.equal(pythonCommentFeature(`x=f'{value}' # one\n`), pythonCommentFeature(`x=f'{value}' # two\n`));
assert.notEqual(observeCandidateSource({ mission, candidate: candidate(1), sourceFiles: { 'k.cu': '// first\nint x;' }, requiredFiles: ['k.cu'] }).implementationFeatureDigest,
  observeCandidateSource({ mission, candidate: candidate(2), sourceFiles: { 'k.cu': '// second\nint x;' }, requiredFiles: ['k.cu'] }).implementationFeatureDigest);
assert.equal(observeCandidateSource({ mission, candidate: candidate(1), sourceFiles: { 'run.py': code(64) }, requiredFiles: ['run.py', 'kernel.py'] }).status, 'unknown');

function fact(index, value, n = 64) {
  const c = candidate(index), source = observed(index, code(n));
  return { schemaVersion: 'operator-studio.round-facts/v1', recordedAt: `2026-10-12T12:0${index}:00.000Z`,
    target: { missionId: mission.id, projectId: mission.projectId, roundId: 'ROUND7' },
    previous: { missionId: mission.id, projectId: mission.projectId, runId: c.sourceRunId, roundId: `ROUND${index}`,
      candidateDigest: c.patchDigest, candidateSourceRunId: c.sourceRunId, goal: 'misleading number 51.20 belongs to 64x32' },
    candidate: { id: c.id, digest: c.patchDigest, sourceRunId: c.sourceRunId, sourceObservation: source },
    benchmark: { status: 'observed', runId: `bench-${index}`, taskId: `queue-${index}`, comparisonBaselineRunId: 'baseline-1',
      backendTaskId: `backend-${index}`, semanticDigest: 'semantic-one', oracleDigest: 'sha256:' + 'a'.repeat(64),
      sourceBinding: { candidateSourceDigest: source.files[0].sourceDigest, oracleDigest: 'sha256:' + 'a'.repeat(64),
        binding: { runId: `bench-${index}`, candidateDigest: c.patchDigest, sourceRunId: c.sourceRunId, taskId: `backend-${index}`, semanticDigest: 'semantic-one' } },
      profiles: [{ profile: 'primary', value, unit: 'us', baselineValue: 50.18 }] },
    correctness: { status: 'passed', total: 24 }, gate: { passed: false }, decision: { outcome: 'reject' }, rollback: { status: 'performed' },
    diagnostics: { binding: { runId: `bench-${index}`, candidateDigest: c.patchDigest, sourceRunId: c.sourceRunId }, tracer: { status: 'completed', usableForOptimization: true }, profiler: { status: 'completed' } } };
}
const facts = [fact(6, 52.2, 32), fact(5, 57.2), fact(4, 51.2), fact(3, 73.47), fact(2, 86.27, 32), fact(1, 54.78)];
const state = { iterationStats: { roundBudget: { roundId: 'ROUND7' }, roundFacts: facts[0] }, runHistory: facts.map(roundFacts => ({ roundFacts })) };
const before = JSON.stringify(state);
const selected = selectRoundFactsForPrompt(state, mission);
assert.equal(selected.history.rounds.length, 6);
assert.equal(JSON.stringify(state), before, 'projection must not amend frozen archives');
const fourth = selected.history.rounds.find(item => item.previous.runId === 'generation-4');
assert.equal(fourth.benchmark.profiles[0].value, 51.2);
assert.equal(fourth.sourceMeasurementBinding.status, 'bound');
assert.ok(fourth.candidate.sourceObservation.files[0].configurationEvidence.lines.some(item => item.text.includes('(64, 64, 32, 8, 4)')));
assert.ok(!JSON.stringify(selected.history).includes('misleading number'));
const restored = JSON.parse(JSON.stringify(state));
assert.deepEqual(selectRoundFactsForPrompt(restored, mission), selected);
const old = fact(1, 54.78); delete old.candidate.sourceObservation;
const bad = fact(3, 73.47); bad.candidate.sourceObservation.binding.sourceRunId = 'generation-4';
const other = fact(4, 51.2); other.previous.projectId = 'OTHER';
const unknown = buildBoundIterationHistory({ runHistory: [{ roundFacts: bad }, { roundFacts: other }] }, mission, old);
assert.equal(unknown.rounds.length, 2);
assert.ok(unknown.rounds.every(item => item.candidate.sourceObservation.status === 'unknown'));
const crossed = fact(5, 51.2); crossed.benchmark.sourceBinding.candidateSourceDigest = observed(6, code(32)).files[0].sourceDigest;
assert.equal(buildBoundIterationHistory({}, mission, crossed).rounds[0].sourceMeasurementBinding.status, 'unknown');
const prompt = buildCandidateGenerationPrompt({ mission: { ...mission, iterationContext: selected }, goal: 'continue', workspace: 'safe' });
assert.ok(prompt.includes(JSON.stringify(selected, null, 2)));
assert.match(prompt, /numbers embedded in Goal\/previous.goal/);
assert.match(prompt, /out-of-band ABBA/);
const big = buildBoundIterationHistory({ runHistory: Array.from({ length: 20 }, (_, i) => ({ roundFacts: fact(i + 1, i + 10) })) }, mission, fact(21, 99));
assert.equal(big.rounds.length, 12);
assert.ok(Buffer.byteLength(JSON.stringify(big)) <= big.byteLimit);
console.log('[candidate-history] source/measurement binding, lexical repeat admission, unknown legacy, immutable multi-round prompt and budget tests passed');
// Optional read-only replay of the six-round live archive. This does not upgrade
// that archive: prospective source observations exist only in this test's memory.
if (process.argv.includes('--archive')) {
  const { readFile, readdir } = await import('node:fs/promises');
  const path = await import('node:path');
  const { contentDigest } = await import('../client-runtime/execution-package-contract.mjs');
  const { createMissionProjectState } = await import('../client-runtime/mission-project-state.mjs');
  const root = path.resolve(process.argv[process.argv.indexOf('--archive') + 1]);
  const directories = await readdir(path.join(root, 'runs/automatic/OP14'));
  const outcome = directories.find(name => name.endsWith('-iteration-outcome'));
  const archivePath = path.join(root, 'runs/automatic/OP14', outcome, 'evaluation.json');
  const archiveBytes = await readFile(archivePath);
  const archive = JSON.parse(archiveBytes);
  const record = archive.records.find(item => item.kind === 'mission');
  const archivedMission = { ...record.data, id: record.missionId, projectId: record.projectId };
  const domain = createMissionProjectState({ rootDir: root, workspaceDir: root,
    workspaceDirForMission: () => root, missionSourceDirFor: () => root });
  const replay = { ...domain.createMissionDomainState(archivedMission.id), activeMissionId: archivedMission.id,
    activeProjectId: archivedMission.projectId, missions: [archivedMission], projects: [], runHistory: [] };
  const candidates = archive.records.filter(item => item.kind === 'candidate').map(item => item.data).sort((a, b) => a.id.localeCompare(b.id));
  assert.equal(candidates.length, 6);
  const observations = [];
  for (let i = 0; i < candidates.length; i++) {
    const value = candidates[i];
    const test = archive.records.find(item => item.kind === 'test' && item.data.candidate?.digest === value.patchDigest)?.data;
    assert.ok(test);
    const source = await readFile(path.join(root, 'execution/local-c500-tasks', test.remoteTaskId, 'run.py'), 'utf8');
    assert.equal(contentDigest(source), test.result.measurementBinding.candidateSourceDigest);
    const observation = observeCandidateSource({ mission: archivedMission, candidate: value,
      sourceFiles: { 'run.py': source }, requiredFiles: ['run.py'] });
    observations.push(observation);
    replay.agent = { runId: value.sourceRunId, missionId: archivedMission.id, roundId: `replay-round-${i + 1}`,
      runtimeKind: 'claude-code', status: 'completed', resourceRelease: { confirmed: true } };
    replay.candidateEvaluations = [{ ...value, sourceObservation: observation }];
    replay.appliedCandidateId = value.id;
    replay.benchmark = structuredClone(test);
    replay.baseline = structuredClone(archivedMission.baseline);
    replay.decisionReview = structuredClone(archive.records.find(item => item.kind === 'decision' && item.data.candidateId === value.id)?.data || {});
    replay.iterationStats.roundBudget = { roundId: `replay-round-${i + 2}`, roundNumber: i + 2 };
    domain.resetMissionRunState(replay, 'read-only replay');
  }
  const selected = selectRoundFactsForPrompt(replay, archivedMission);
  assert.equal(selected.history.rounds.length, 6);
  assert.ok(selected.history.rounds.every(item => item.sourceMeasurementBinding.status === 'bound'));
  const fourth = selected.history.rounds.find(item => item.candidate.id === 'candidate-04');
  assert.ok(Math.abs(fourth.benchmark.profiles.find(item => item.profile === 'primary').value - 51.2) < 0.01);
  assert.ok(fourth.candidate.sourceObservation.files[0].configurationEvidence.lines.some(item => item.text.includes('(64, 64, 32, 8, 4)')));
  assert.equal(observations[0].implementationFeatureDigest, observations[2].implementationFeatureDigest);
  assert.equal(new Set(observations.map(item => item.implementationFeatureDigest)).size, 5);
  assert.equal(contentDigest(await readFile(archivePath)), contentDigest(archiveBytes), 'original archive must remain unchanged');
  assert.ok(archive.records.filter(item => item.kind === 'round').every(item => !item.data.roundFacts.candidate.sourceObservation), 'old archive is not backfilled');
  console.log(JSON.stringify({ check: 'six_round_archive_read_only_replay', rounds: 6, distinctSourceFeatures: 5,
    allSourceMeasurementBindings: 'bound_in_prospective_replay_only', round4PrimaryUs: fourth.benchmark.profiles.find(item => item.profile === 'primary').value,
    promptHistoryBytes: Buffer.byteLength(JSON.stringify(selected.history)), archiveUnchanged: true }));
}
// Read the frozen count/profile contract; this fixture intentionally has only
// two cases and a device-neutral target, independent of the hardware campaign.
const { selectReferenceCandidateStart } = await import('../client-runtime/candidate-generation/index.mjs');
const { benchmarkComparisonFor } = await import('../client-runtime/evidence-decision.mjs');
const { semanticTestSpecDigest } = await import('../client-runtime/semantic-snapshot.mjs');
const { createRoundRecoveryService } = await import('../client-runtime/application/round-recovery-service.mjs');
const hash = char => 'sha256:' + char.repeat(64);
const referenceSpec = { correctness: { requestedCases: 2, requiredCategories: ['tiny'] },
  benchmark: { primaryProfile: 'main', requiredProfiles: ['main', 'edge'] } };
const referenceMission = { id: 'MIS_REFERENCE', projectId: 'PRJ_REFERENCE',
  testMatrix: { correctnessCases: 2, environments: ['device-neutral'], testSpec: referenceSpec },
  semanticSnapshot: { status: 'frozen', snapshotId: 'SEM_REFERENCE', digest: hash('a'), testSpec: referenceSpec,
    correctnessContract: { oracleDigest: hash('b') }, benchmarkContract: { baselineDigest: hash('b') } } };
const specDigest = semanticTestSpecDigest(referenceSpec);
function referenceHistory(number, ratio, raw = 100) {
  const c = { id: 'reference-' + number, digest: hash(String(number)), sourceRunId: 'source-' + number };
  const binding = { missionId: referenceMission.id, candidateId: c.id, candidateDigest: c.digest,
    sourceRunId: c.sourceRunId, runId: 'run-' + number, taskId: 'backend-' + number, semanticDigest: hash('a') };
  const semanticBinding = { semanticSnapshotId: 'SEM_REFERENCE', semanticDigest: hash('a'),
    testSpecDigest: specDigest, oracleDigest: hash('b'), baselineDigest: hash('b') };
  const executionPackage = { workspaceId: referenceMission.id, packageDigest: hash(String(number)),
    environmentDigest: hash('c'), acceptanceDigest: hash('d') };
  const measurementBinding = { binding, candidateSourceDigest: hash('e'), oracleDigest: hash('b') };
  const rows = ['main', 'edge'].map(profile => ({ profile, environment: 'device-neutral', metric: 'latency p50', unit: 'us',
    value: raw, settled: true, comparisonUsable: true, referenceMeasurement: { p50Us: raw / ratio, settled: true },
    measurementEvidence: { pairing: { method: 'interleaved-abba', withinPairAgreement: true } } }));
  const comparisons = rows.map(row => benchmarkComparisonFor(row, { requirePairing: true, expectedBinding: binding,
    purpose: 'candidate', runId: binding.runId, candidateSourceDigest: hash('e'), semanticBinding,
    actualSemanticBinding: semanticBinding, semanticSnapshot: referenceMission.semanticSnapshot,
    testSpecDigest: specDigest, frozenTestSpecDigest: specDigest, measurementBinding,
    executionPackage, actualExecutionPackage: executionPackage }));
  const decision = { schemaVersion: 'operator-studio.evidence-decision/v1', binding, correctness: { passed: true },
    execution: { liveHardware: true }, benchmark: { valid: true, comparisonUsable: true, comparisons },
    adoption: { status: 'reference' }, progress: { retainable: false, status: 'no_current_best' } };
  const frozen = { schemaVersion: 'operator-studio.pending-candidate/v1', status: 'awaiting_backend',
    missionId: referenceMission.id, candidateId: c.id, sourceRunId: c.sourceRunId, patchDigest: c.digest,
    roundId: referenceMission.id + ':round:' + number, manifestDigest: hash(String(number)),
    semanticDigest: hash('a'), testSpecDigest: specDigest, baselineDigest: hash('b'),
    artifactPath: '/controlled/pending-candidate-' + String(number).repeat(64) + '.json',
    files: [{ path: 'run.py', digest: hash('e'), size: 20 }] };
  return { runId: c.sourceRunId, roundId: frozen.roundId, candidateId: c.id, candidateDigest: c.digest,
    candidateSourceRunId: c.sourceRunId, benchmark: { status: 'complete', purpose: 'candidate', candidate: c,
      runId: binding.runId, testTaskId: 'queue-' + number, remoteTaskId: binding.taskId, semanticBinding,
      matrix: structuredClone(referenceMission.testMatrix), automaticFrozenCandidate: frozen,
      comparisonBaseline: { runId: 'formal-baseline' }, resourceRelease: { confirmed: true },
      executionPackage, evidenceDecision: decision,
      result: { semanticBinding, measurementBinding, executionPackage, environment: { liveHardware: true }, benchmark: rows,
        correctness: { status: 'passed', passed: true, total: 2, passedCases: 2, executedCases: 2,
          categories: ['tiny'], caseNames: ['one', 'two'], caseResults: [{ case: 'one', passed: true }, { case: 'two', passed: true }],
          coverage: { complete: true, requiredCases: 2, plannedCases: 2, executedCases: 2, passedCases: 2, skippedCases: 0 } } } },
    decisionReview: { status: 'resolved', candidateId: c.id, gate: { decision } } };
}
const referenceState = { activeMissionId: referenceMission.id, currentBest: {},
  baseline: { status: 'complete', evidence: { runId: 'formal-baseline', liveHardware: true, testSpecDigest: specDigest } },
  runHistory: [referenceHistory(2, 1.5, 20), referenceHistory(1, 1.1, 90)] };
const referenceBytes = JSON.stringify(referenceState);
const chosen = selectReferenceCandidateStart({ state: referenceState, mission: referenceMission });
assert.equal(chosen.status, 'selected');
assert.equal(chosen.binding.sourceRunId, 'source-1', 'paired ranking must contradict the raw latency ordering');
assert.equal(chosen.authority, 'reference_start_only');
assert.equal(chosen.comparisons.length, 2);
assert.equal(JSON.stringify(referenceState), referenceBytes);
assert.equal(selectReferenceCandidateStart({ state: { ...referenceState, currentBest: { candidateId: 'accepted' } }, mission: referenceMission }).status, 'current_best_preserved');
const tieState = structuredClone(referenceState);tieState.runHistory[0] = referenceHistory(2, 1.1, 11);
assert.equal(selectReferenceCandidateStart({ state: tieState, mission: referenceMission }).binding.sourceRunId, 'source-1');
tieState.runHistory.reverse();
assert.equal(selectReferenceCandidateStart({ state: tieState, mission: referenceMission }).binding.sourceRunId, 'source-1');
for (const [name, change] of [
  ['missing frozen source', h => { delete h.benchmark.automaticFrozenCandidate; }],
  ['foreign Mission', h => { h.benchmark.automaticFrozenCandidate.missionId = 'FOREIGN'; }],
  ['wrong candidate identity', h => { h.candidateDigest = hash('f'); }],
  ['partial correctness', h => { h.benchmark.result.correctness.coverage.executedCases = 1; }],
  ['failed case', h => { h.benchmark.result.correctness.caseResults[1].passed = false; }],
  ['duplicate case', h => { h.benchmark.result.correctness.caseResults[1].case = 'one'; }],
  ['missing profile', h => { h.benchmark.result.benchmark.pop(); }],
  ['unsettled non-primary', h => { h.benchmark.result.benchmark[1].settled = false; }],
  ['legacy comparison', h => { delete h.benchmark.result.benchmark[0].measurementEvidence.pairing; }],
  ['source mismatch', h => { h.benchmark.result.measurementBinding.candidateSourceDigest = hash('f'); }],
  ['queue/backend swapped', h => { h.benchmark.remoteTaskId = h.benchmark.testTaskId; }],
  ['semantic mismatch', h => { h.benchmark.result.semanticBinding = { ...h.benchmark.semanticBinding, oracleDigest: hash('f') }; }],
  ['environment mismatch', h => { h.benchmark.result.executionPackage = { ...h.benchmark.executionPackage, environmentDigest: hash('f') }; }],
  ['unreleased result', h => { h.benchmark.resourceRelease.confirmed = false; }],
]) {
  const row = referenceHistory(1, 1.1);change(row);
  assert.equal(selectReferenceCandidateStart({ state: { ...referenceState, runHistory: [row] }, mission: referenceMission }).status, 'unavailable', name);
}
const envChange = structuredClone(referenceState);
envChange.benchmark = { executionPackage: { environmentDigest: hash('f'), acceptanceDigest: hash('d') },
  result: { executionPackage: { environmentDigest: hash('f'), acceptanceDigest: hash('d') } } };
assert.equal(selectReferenceCandidateStart({ state: envChange, mission: referenceMission }).status, 'unavailable');
console.log('[candidate-history] paired reference ranking, stable ties, unchanged best and incomplete/conflicting evidence exclusions passed');

// Recovery effects are tested through the existing service; the Workspace test
// separately exercises the real Git and immutable-store effects.
const selectedFrozen = chosen.frozenCandidate;
const originalDiff = { workspace: '/w', diff: 'original', digest: hash('f'), changedFiles: ['run.py'], head: 'head' };
const targetDiff = { workspace: '/w', diff: 'target', digest: selectedFrozen.patchDigest, changedFiles: ['run.py'] };
const effects = [];
let currentDiff = originalDiff, failReplace = false, failVerify = false, failRollback = false;
const recovery = createRoundRecoveryService({ isManagedWorkspaceRuntimeMode: mode => mode === 'managed',
  captureDiff: async () => structuredClone(currentDiff),
  createWorkspaceCheckpoint: async missionId => { effects.push('checkpoint');return { id: 'protected', missionId, stableDigest: originalDiff.digest }; },
  readPendingCandidate: async frozen => { effects.push('read');assert.deepEqual(frozen, selectedFrozen);
    return { manifestDigest: frozen.manifestDigest, manifest: { ...frozen, workspace: '/w', diff: targetDiff } }; },
  replaceWorkspaceDiff: async args => { effects.push('replace');assert.deepEqual(args.currentDiff, originalDiff);
    currentDiff = { ...targetDiff, head: originalDiff.head };
    if (failReplace) throw Object.assign(new Error('incompatible patch'), { code: 'PATCH_CONFLICT' });
    return { changed: true }; },
  verifyPendingCandidateWorkspace: async (frozen, args) => { effects.push('verify');assert.equal(args.diff.digest, frozen.patchDigest);
    if (failVerify) throw Object.assign(new Error('dependency bytes changed'), { code: 'SOURCE_CONFLICT' });
    return { missionId: frozen.missionId, manifestDigest: frozen.manifestDigest, candidateId: frozen.candidateId,
      patchDigest: frozen.patchDigest, files: frozen.files }; },
  restoreWorkspaceCheckpoint: async cp => { effects.push('rollback');assert.equal(cp.id, 'protected');
    if (failRollback) throw new Error('restore unavailable');currentDiff = originalDiff; },
});
const callRecovery = state => recovery.restoreReferenceStart({ state, mission: referenceMission, workspace: '/w', runtimeMode: 'managed' });
const referenceRestored = await callRecovery(referenceState);
assert.equal(referenceRestored.verified, true);assert.equal(referenceRestored.startingDigest, selectedFrozen.patchDigest);
assert.deepEqual(effects, ['read', 'checkpoint', 'replace', 'verify']);
assert.equal(JSON.stringify(referenceState), referenceBytes, 'restoration metadata does not mutate Gate/best/budgets/history');
for (const mode of ['replace', 'verify']) {
  effects.length = 0;currentDiff = originalDiff;failReplace = mode === 'replace';failVerify = mode === 'verify';
  await assert.rejects(callRecovery(referenceState), error => error.code === 'REFERENCE_START_RESTORE_FAILED' && error.details.restoredOriginal);
  assert.equal(effects.at(-1), 'rollback');assert.deepEqual(currentDiff, originalDiff);
}
failReplace = true;failRollback = true;currentDiff = originalDiff;
await assert.rejects(callRecovery(referenceState), error => error.code === 'REFERENCE_START_ROLLBACK_FAILED');
effects.length = 0;
await callRecovery({ ...referenceState, currentBest: { candidateId: 'accepted' } });
assert.deepEqual(effects, []);
assert.equal(await recovery.restoreReferenceStart({ state: referenceState, mission: referenceMission, workspace: '/w', runtimeMode: 'managed', metadataRepair: {} }), null);
await assert.rejects(callRecovery({ ...referenceState, missionPaused: true }), error => error.code === 'REFERENCE_START_BLOCKED');
await assert.rejects(callRecovery({ ...referenceState, workflowRecovery: { resourceRelease: { confirmed: false, status: 'pending' } } }), error => error.code === 'MISSION_RESOURCE_RELEASE_PENDING');
assert.deepEqual(effects, []);
console.log('[candidate-history] selected source recovery verifies before success; mutation failures restore checkpoint and block generation');

const duplicateConflict = structuredClone(referenceState); duplicateConflict.runHistory.push(structuredClone(duplicateConflict.runHistory[0])); duplicateConflict.runHistory.at(-1).benchmark.automaticFrozenCandidate.manifestDigest = hash('f');
assert.equal(selectReferenceCandidateStart({ state: duplicateConflict, mission: referenceMission }).status, 'unavailable');
await assert.rejects(callRecovery({ ...referenceState, agent: { runId: 'active-agent', status: 'running' } }), error => error.code === 'REFERENCE_START_BLOCKED');

// Query one exact measured parent without changing reference ranking or best.
const { selectMeasuredCandidateParent } = await import('../client-runtime/candidate-generation/index.mjs');
const wanted = { ...chosen.binding };
const parentInput = { ...referenceState, currentBest: { candidateId: 'retained-separately' } };
const parentBefore = structuredClone(parentInput);
const measuredParent = selectMeasuredCandidateParent({ state: parentInput, mission: referenceMission, binding: wanted });
assert.equal(measuredParent.status, 'selected');
assert.deepEqual(measuredParent.binding, wanted);
assert.deepEqual(parentInput, parentBefore, 'parent inspection cannot replace or clear currentBest');
assert.equal(selectMeasuredCandidateParent({ state: { ...referenceState, currentBest: { candidateId: wanted.candidateId } },
  mission: referenceMission, binding: wanted }).status, 'selected', 'legacy lookup without a frozen best retains the original matching-baseline checks');
for (const key of ['missionId', 'projectId', 'candidateId', 'candidateDigest', 'sourceRunId', 'manifestDigest', 'runId', 'taskId', 'queueTaskId']) {
  const changed = { ...wanted, [key]: 'foreign-parent' };
  assert.equal(selectMeasuredCandidateParent({ state: parentInput, mission: referenceMission, binding: changed }).status, 'unavailable', key);
}
const slower = { ...wanted, ...referenceHistory(2, 1.5).benchmark.evidenceDecision.binding,
  queueTaskId: 'queue-2', manifestDigest: hash('2'), roundId: referenceMission.id + ':round:2', roundNumber: 2 };
assert.equal(selectMeasuredCandidateParent({ state: parentInput, mission: referenceMission, binding: slower }).binding.sourceRunId, 'source-2',
  'a retained parent is inspected by exact identity, not silently replaced by the fastest history row');
const unstableParent = structuredClone(referenceState);
unstableParent.runHistory[1].benchmark.result.benchmark[1].settled = false;
assert.equal(selectMeasuredCandidateParent({ state: unstableParent, mission: referenceMission, binding: wanted }).status, 'unavailable');
const newerAttempts = Array.from({ length: 21 }, (_, index) => ({ runId: 'newer-failed-generation-' + (22 - index),
  benchmark: { status: 'failed', purpose: 'candidate' }, decisionReview: { status: 'unresolved' } }));
const oldExactParentState = { ...referenceState, runHistory: [...newerAttempts, structuredClone(referenceState.runHistory[1])] };
const oldExactParentBefore = structuredClone(oldExactParentState);
assert.equal(selectReferenceCandidateStart({ state: oldExactParentState, mission: referenceMission }).status, 'unavailable',
  'automatic reference ranking keeps its original newest-20 history window');
assert.deepEqual(selectMeasuredCandidateParent({ state: oldExactParentState, mission: referenceMission, binding: wanted }).binding, wanted,
  'an exact measured parent remains available after 21 newer generation attempts');
assert.deepEqual(oldExactParentState, oldExactParentBefore, 'full-history inspection does not rewrite attempts or their evidence');
const oldUnreleasedParentState = structuredClone(oldExactParentState);
oldUnreleasedParentState.runHistory.at(-1).benchmark.resourceRelease.confirmed = false;
assert.equal(selectMeasuredCandidateParent({ state: oldUnreleasedParentState, mission: referenceMission, binding: wanted }).status, 'unavailable',
  'older exact matches still require original resource release');
console.log('[candidate-history] exact measured-parent inspection retains complete paired/coverage/identity gates without choosing or adopting best');

// Native mean parents use the same full comparison reader as the Gate. These
// synthetic batches are CPU contract inputs, never live measurement evidence.
const meanMeasurement = { schemaVersion: 'operator-studio.benchmark-measurement/v1',
  timeScope: 'kernel-duration-sum-per-invocation', statistic: 'arithmetic-mean', unit: 'us', backend: 'mcpti' };
const meanSpec = { ...structuredClone(referenceSpec), benchmark: { ...referenceSpec.benchmark,
  measurement: meanMeasurement, warmup: 50, repeats: 200, settleTolerance: .02, maxSettlements: 8 } };
const meanSpecDigest = semanticTestSpecDigest(meanSpec);
const meanMission = { ...referenceMission, testMatrix: { ...referenceMission.testMatrix, testSpec: meanSpec },
  semanticSnapshot: { ...referenceMission.semanticSnapshot, testSpec: meanSpec } };
const meanHistory = referenceHistory(1, .8, 8);
const meanBenchmark = meanHistory.benchmark;
meanBenchmark.matrix = structuredClone(meanMission.testMatrix);
meanBenchmark.automaticFrozenCandidate.testSpecDigest = meanSpecDigest;
meanBenchmark.semanticBinding.testSpecDigest = meanBenchmark.result.semanticBinding.testSpecDigest = meanSpecDigest;
const meanEvidence = valueUs => ({ schemaVersion: 'operator-studio.measurement-evidence/v2',
  method: 'consecutive-settlement-arithmetic-mean', measurement: meanMeasurement,
  tolerance: .02, maxSettlements: 8, scoredSettlement: 2, withinRunAgreement: true,
  settlements: [1, 2].map(() => ({ valueUs, samples: 200, warmup: 50,
    timing: { kind: 'maca-mcpti-kernel-mean-v1', statistic: 'arithmetic-mean', timeScope: 'kernel-duration-sum-per-invocation' } })) });
for (const row of meanBenchmark.result.benchmark) {
  row.metric = 'kernel_sum_mean_us';
  row.referenceMeasurement = { valueUs: 10, settled: true, measurementEvidence: meanEvidence(10) };
  row.measurementEvidence = { ...meanEvidence(8), pairing: {
    method: 'interleaved-abba', windowing: 'rolling-consecutive-pairs', tolerance: .02,
    maxSettlementsPerSide: 8, withinPairAgreement: true, failureReason: null,
    sequence: [
      { ordinal: 1, side: 'reference', settlement: 1, valueUs: 10 },
      { ordinal: 2, side: 'candidate', settlement: 1, valueUs: 8 },
      { ordinal: 3, side: 'candidate', settlement: 2, valueUs: 8 },
      { ordinal: 4, side: 'reference', settlement: 2, valueUs: 10 },
    ],
    blocks: [{ settlements: [1, 2], referenceRelativeDrift: 0, candidateRelativeDrift: 0,
      forwardSpeedup: 1.25, reverseSpeedup: 1.25, speedupRelativeDrift: 0, comparisonUsable: true }],
  } };
}
meanBenchmark.evidenceDecision.benchmark.comparisons = meanBenchmark.result.benchmark.map(row => benchmarkComparisonFor(row, {
  requirePairing: true, purpose: 'candidate', expectedBinding: meanBenchmark.evidenceDecision.binding,
  candidateSourceDigest: hash('e'), semanticSnapshot: meanMission.semanticSnapshot,
  semanticBinding: meanBenchmark.semanticBinding, actualSemanticBinding: meanBenchmark.result.semanticBinding,
  measurementBinding: meanBenchmark.result.measurementBinding, runId: meanBenchmark.runId,
  executionPackage: meanBenchmark.executionPackage, actualExecutionPackage: meanBenchmark.result.executionPackage,
  testSpecDigest: meanSpecDigest, frozenTestSpecDigest: meanSpecDigest,
}));
assert.ok(meanBenchmark.evidenceDecision.benchmark.comparisons.every(row => row.usable && row.orderObservations.status === 'observed'));
const meanState = { ...referenceState, baseline: { ...referenceState.baseline,
  evidence: { ...referenceState.baseline.evidence, testSpecDigest: meanSpecDigest } }, runHistory: [meanHistory] };
const meanBefore = structuredClone(meanState);
assert.equal(selectReferenceCandidateStart({ state: meanState, mission: meanMission }).status, 'selected');
const meanParent = selectMeasuredCandidateParent({ state: meanState, mission: meanMission, binding: wanted });
assert.equal(meanParent.status, 'selected');
assert.deepEqual(meanParent.binding, wanted);
assert.ok(meanParent.comparisons.every(row => row.metric === 'kernel_sum_mean_us' && row.candidateOverReference === .8));
assert.deepEqual(meanState, meanBefore, 'qualified mean lookup must not rewrite historical receipts');
for (const [name, mutate] of [
  ['unknown metric', row => { row.result.benchmark[0].metric = 'custom_mean_us'; }],
  ['inconsistent native recipe', row => { row.result.benchmark[0].measurementEvidence.measurement.statistic = 'median'; }],
  ['inconsistent reference valueUs', row => { row.result.benchmark[0].referenceMeasurement.valueUs = 15; }],
  ['conflicting stored comparison', row => { row.evidenceDecision.benchmark.comparisons[0].candidateOverReference = .1; }],
]) {
  const changed = structuredClone(meanState); mutate(changed.runHistory[0].benchmark);
  assert.equal(selectMeasuredCandidateParent({ state: changed, mission: meanMission, binding: wanted }).status, 'unavailable', name);
}
console.log('[candidate-history] qualified native-mean reference/parent selection and metric/recipe/paired/binding/release refusals passed');


// Compatibility is reference authority only: do not migrate an old decision or
// manufacture new directional evidence from a historically scalar comparison.
const oldPolicyReference = () => {
  const row = referenceHistory(1, 1.1);
  row.benchmark.evidenceDecision.policyVersion = 'operator-studio.evidence-policy/2026-09-12';
  for (const comparison of row.benchmark.evidenceDecision.benchmark.comparisons) delete comparison.orderObservations;
  return row;
};
const oldReferenceState = { ...referenceState, runHistory: [oldPolicyReference()] };
const oldReferenceBefore = structuredClone(oldReferenceState);
const oldSelected = selectReferenceCandidateStart({ state: oldReferenceState, mission: referenceMission });
assert.equal(oldSelected.status, 'selected');
assert.equal(oldSelected.authority, 'reference_start_only');
assert.ok(oldSelected.comparisons.every(comparison => !Object.hasOwn(comparison, 'orderObservations')));
assert.deepEqual(oldReferenceState, oldReferenceBefore, 'old decisions remain byte-structure unchanged');
const { benchmarkDirectionFor: referenceDirection } = await import('../client-runtime/evidence-decision.mjs');
assert.equal(referenceDirection(oldSelected.comparisons[0]).status, 'unknown');
for (const mutate of [
  row => { delete row.benchmark.evidenceDecision.policyVersion; },
  row => { row.benchmark.evidenceDecision.policyVersion = 'unknown-policy'; },
  row => { row.benchmark.evidenceDecision.benchmark.comparisons[0].orderObservations = null; },
  row => { row.benchmark.evidenceDecision.benchmark.comparisons[0].candidateOverReference = .1; },
  row => { row.benchmark.result.measurementBinding.candidateSourceDigest = hash('f'); },
]) {
  const row = oldPolicyReference(); mutate(row);
  assert.equal(selectReferenceCandidateStart({ state: { ...referenceState, runHistory: [row] }, mission: referenceMission }).status, 'unavailable');
}
const oldParentState = { ...oldReferenceState, currentBest: { candidateId: 'retained-old-best' } };
const oldParentBefore = structuredClone(oldParentState);
const oldParent = selectMeasuredCandidateParent({ state: oldParentState, mission: referenceMission, binding: oldSelected.binding });
assert.equal(oldParent.status, 'selected');
assert.ok(oldParent.comparisons.every(comparison => !Object.hasOwn(comparison, 'orderObservations')));
assert.deepEqual(oldParentState, oldParentBefore, 'compatible parent lookup cannot clear or rank away the old best');
console.log('[candidate-history] known old policy reference compatibility preserves identities and missing direction authority');

// A newer rejected candidate has a fresh reference run. Its original measured
// best remains usable only through the frozen accepted receipt, not by rewriting
// the current baseline or admitting arbitrary older history.
const { measuredParentFixture } = await import('./measured-parent-fixture.mjs');
const { createSemanticSnapshot, freezeSemanticSnapshot } = await import('../client-runtime/semantic-snapshot.mjs');
const { normalizeMissionTestMatrix } = await import('../client-runtime/test-spec.mjs');
const { canonicalJson, contentDigest } = await import('../client-runtime/execution-package-contract.mjs');
const retainedMission = { id: 'MIS_RETAINED', projectId: 'PRJ_RETAINED', title: 'identity', operator: 'identity',
  testMatrix: normalizeMissionTestMatrix({ environments: ['CPU'], correctnessCases: 4,
    correctness: { tensors: { inputs: [{ name: 'x', dtype: 'float32', shape: ['N'] }], outputs: [{ name: 'y', dtype: 'float32', shape: ['N'] }] } },
    benchmark: { shapes: ['primary', 'small', 'boundary'].map(name => ({ name, dims: { N: 1 }, inputShapes: { x: [1] } })) } }) };
retainedMission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission: retainedMission,
  semanticDraft: { operator: 'identity', inputs: [{ name: 'x', dtype: 'float32', shape: [1] }],
    outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
const initialRetainedState = { activeMissionId: retainedMission.id, testMatrix: retainedMission.testMatrix,
  baseline: {}, currentBest: { candidateId: 'retained-best', value: 5, status: 'active' } };
const retainedFixture = measuredParentFixture({ state: initialRetainedState, mission: retainedMission,
  source: 'def run(x): return x\n', patchDigest: hash('c'), now: '2026-10-25T12:00:00.000Z' });
retainedMission.semanticSnapshot = retainedFixture.semanticSnapshot;
const repeatedReference = { ...initialRetainedState, currentBest: retainedFixture.currentBest,
  baseline: structuredClone(retainedFixture.baseline), runHistory: [structuredClone(retainedFixture.history)] };
repeatedReference.baseline.evidence.runId = 'newer-rejected-candidate-reference';
repeatedReference.baseline.evidence.testTaskId = 'newer-rejected-candidate-reference-queue';
const repeatedBefore = structuredClone(repeatedReference);
const exactRetained = input => selectMeasuredCandidateParent({ state: input, mission: retainedMission, binding: retainedFixture.parent.binding });
assert.equal(exactRetained(repeatedReference).status, 'selected');
assert.deepEqual(repeatedReference, repeatedBefore, 'inspection keeps the actual current reference and all old evidence unchanged');
const oldRetainedParentState = { ...repeatedReference, runHistory: [...newerAttempts, structuredClone(retainedFixture.history)] };
const oldRetainedParentBefore = structuredClone(oldRetainedParentState);
assert.equal(exactRetained(oldRetainedParentState).status, 'selected',
  'the original first-round retained best remains selectable in round 23 after its baseline was measured again');
assert.deepEqual(oldRetainedParentState, oldRetainedParentBefore, 'deep retained-parent lookup preserves the current baseline and frozen acceptance');
const historicalRetained = structuredClone(repeatedReference);
const preserveOldPolicy = value => {
  if (!value || typeof value !== 'object') return;
  if (value.schemaVersion === 'operator-studio.evidence-decision/v1') value.policyVersion = 'operator-studio.evidence-policy/2026-09-12';
  delete value.orderObservations;
  for (const child of Object.values(value)) preserveOldPolicy(child);
};
preserveOldPolicy(historicalRetained);
const historicalFrozen = historicalRetained.currentBest.frozenCandidate;
historicalFrozen.evidenceDigest = contentDigest(canonicalJson({ identity: historicalFrozen.identity, acceptance: historicalFrozen.acceptance }));
const historicalBefore = structuredClone(historicalRetained);
assert.equal(exactRetained(historicalRetained).status, 'selected', 'known original policy retains source-only compatibility without a new Gate verdict');
assert.deepEqual(historicalRetained, historicalBefore);
for (const [name, mutate] of [
  ['unsigned original receipt', value => { value.currentBest.frozenCandidate.acceptance.baselineEvidence.runId = 'foreign'; }],
  ['rehashed foreign reference identity', value => {
    const f = value.currentBest.frozenCandidate;
    f.acceptance.baselineEvidence.runId = f.identity.baselineRunId = f.acceptance.benchmark.comparisonBaseline.runId = 'foreign';
    f.evidenceDigest = contentDigest(canonicalJson({ identity: f.identity, acceptance: f.acceptance }));
  }],
  ['history conflict', value => { value.runHistory[0].benchmark.result.correctness.passedCases -= 1; }],
  ['current oracle changed', value => { value.baseline.oracleRunPy += '# changed\n'; }],
  ['original live proof missing', value => { delete value.currentBest.frozenCandidate.acceptance.baselineEvidence.liveHardware; }],
  ['current baseline unavailable', value => { value.baseline.status = 'missing'; }],
  ['different current conditions', value => {
    value.benchmark = { executionPackage: { environmentDigest: hash('d'), acceptanceDigest: hash('e') },
      result: { executionPackage: { environmentDigest: hash('d'), acceptanceDigest: hash('e') } } };
  }],
  ['no exact retained best', value => { value.currentBest = {}; }],
]) {
  const changed = structuredClone(repeatedReference); mutate(changed);
  assert.equal(exactRetained(changed).status, 'unavailable', name);
}
console.log('[candidate-history] exact retained best uses its original frozen reference; fresh baseline, receipt/history/oracle/condition refusals preserved');
