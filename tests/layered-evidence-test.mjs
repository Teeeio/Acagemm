import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { writeGenerationEvidence, verifyGenerationEvidence } from '../client-runtime/agent-runtime/evidence-files.mjs';
import { normalizeMissionTestMatrix, testSpecAgentInstruction } from '../client-runtime/test-spec.mjs';
const root = await mkdtemp(path.join(os.tmpdir(), 'layered-context-'));
try {
  const mission = { id: 'mission', title: 'Frozen task', operatorProfile: { originalContract: 'retain exact bytes' },
    semanticSnapshot: { status: 'frozen', semanticContract: { rule: 'unchanged semantics' } } };
  const matrix = { correctnessCases: 24, warmup: 50, repeats: 200 };
  const snapshot = { knownFeedback: [{ sourceRunId: 'original', candidateId: 'candidate', status: 'ready',
    performance: { metric: 'kernel_mean', unit: 'us', profiles: [{ profile: 'primary', value: 1.5,
      referenceValue: 2, comparisonUsable: false }] }, error: 'Original long error '.repeat(4000) }], pendingCandidates: [] };
  const index = await writeGenerationEvidence({ directory: path.join(root, 'public-evidence/run_original'),
    mission, runId: 'run_original', roundId: 'mission:round:18', generationSnapshot: snapshot,
    baseline: {}, testMatrix: matrix });
  const directory = path.dirname(index.path);
  const task = JSON.parse(await readFile(path.join(directory, 'task.json'), 'utf8'));
  assert.deepEqual(task.operatorProfile, mission.operatorProfile);
  assert.deepEqual(task.semanticSnapshot, mission.semanticSnapshot);
  assert.deepEqual(task.testMatrix, normalizeMissionTestMatrix(matrix));
  assert.equal(await readFile(path.join(directory, 'contract.txt'), 'utf8'), testSpecAgentInstruction(matrix));
  assert.match(await readFile(path.join(directory, 'history.tsv'), 'utf8'), /primary\tkernel_mean\tus\t1.5\t2\tfalse\tfeedback-1.json/);
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'feedback-1.json'), 'utf8')), snapshot.knownFeedback[0]);
  snapshot.knownFeedback[0].error = 'later state';
  const identity = { bridgeDir: root, missionId: mission.id, roundId: index.roundId };
  await verifyGenerationEvidence(index, identity);
  await assert.rejects(verifyGenerationEvidence(index, { ...identity, roundId: 'new-round' }), { code: 'GENERATION_EVIDENCE_CHANGED' });
  await writeFile(path.join(directory, 'contract.txt'), 'changed rule');
  await assert.rejects(verifyGenerationEvidence(index, identity), { code: 'GENERATION_EVIDENCE_CHANGED' });
  console.log('[layered-evidence] full contract, normalized matrix, shared metric/unit, invalid-profile retention, long errors, immutable cutoff and recovery tamper refusal passed');
} finally {
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('layered-context-'));
  await rm(root, { recursive: true, force: true });
}
