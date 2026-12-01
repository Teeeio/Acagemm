// Harness input preparation and read-only provenance. No Runtime workflow/state.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIndependentExperiment, inspectIndependentExperiment } from '../../client-runtime/experiment-storage.mjs';
import { normalizeGenericMissionSpecification } from '../../tools/local-c500-tester/mission-spec.mjs';

export const repository = path.resolve(import.meta.dirname, '../..');
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => Object.assign(new Error(message), { code: 'HARNESS_INPUT_CONFLICT' });
const jsonBytes = value => JSON.stringify(value, null, 2) + '\n';
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const safeName = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);

export async function captureSource() {
  const entries = [];
  const walk = async relative => {
    const file = path.join(repository, relative);
    const info = await lstat(file);
    if (info.isSymbolicLink()) throw fail(`Source link: ${relative}`);
    if (info.isDirectory()) {
      for (const name of (await readdir(file)).sort()) {
        if (['node_modules', '__pycache__', '.pytest_cache'].includes(name)) continue;
        await walk(`${relative}/${name}`);
      }
    } else if (info.isFile()) entries.push({ path: relative, sha256: sha256(await readFile(file)) });
  };
  for (const name of ['client-runtime', 'tools', 'scripts', 'tests', 'package.json', 'package-lock.json']) await walk(name);
  return { entries, digest: sha256(JSON.stringify(entries)) };
}

export function batchMembers(taskSet, batch) {
  const make = (taskId, replicate = 1, condition = 'local-only') => ({ taskId, replicate, condition });
  if (batch === 'foundation') return taskSet.foundation.map(id => make(id));
  if (batch === 'coverage') return taskSet.entries.map(item => make(item.taskId));
  if (batch === 'repeat') return taskSet.repeats.flatMap(id => [1, 2, 3].map(repeat => make(id, repeat)));
  // Frozen before execution; these are paired conditions, not replacements for failures.
  if (batch === 'memory-comparison') return ['OP01', 'OP09', 'OP14'].flatMap(id => ['local-only', 'facts-only'].map(condition => make(id, 1, condition)));
  throw fail(`Unknown batch ${batch}`);
}

export async function prepareBatch({ rootDir, batch, batchId, taskSetPath, taskSetDigest, snapshotPath, snapshotDigest, configPath }) {
  if (!path.isAbsolute(rootDir) || path.resolve(rootDir) === path.parse(rootDir).root || !safeName(batchId)) throw fail('A new absolute batch directory and portable batchId are required.');
  const taskBytes = await readFile(taskSetPath);
  if (sha256(taskBytes) !== taskSetDigest) throw fail('Frozen task set digest mismatch.');
  const taskSet = JSON.parse(taskBytes);
  if (taskSet.schemaVersion !== 'operator-studio.local-harness-task-set/v1' || taskSet.scope !== 'task-preparation') throw fail('Unsupported task set.');
  if (taskSet.runnerDigest !== sha256(await readFile(path.join(repository, 'tools/local-c500-runner.py')))) throw fail('Runner changed since task preparation.');
  const configBytes = await readFile(configPath);
  const config = JSON.parse(configBytes);
  if (config.backend !== 'local-shared-gpu' || config.runtime !== 'claude-code' || config.measurement?.gpuConcurrency !== 1
    || config.budgets?.roundWallMs !== 900000 || config.budgets?.unknownUsageIsZero !== false
    || !Number.isSafeInteger(config.budgets.mainAgentMs) || config.budgets.mainAgentMs < 1
    || !Number.isSafeInteger(config.budgets.maxEvidenceRoundsPerExperiment) || config.budgets.maxEvidenceRoundsPerExperiment < 1) throw fail('Unsupported frozen execution configuration.');
  const members = batchMembers(taskSet, batch);
  const budget = config.budgets.batches.find(item => item.id === batch);
  if (!budget || members.length !== budget.missions || !Number.isSafeInteger(budget.wallMs) || budget.wallMs < 1) throw fail('Batch membership/budget mismatch.');
  const source = await captureSource();
  const prepared = [];
  // Validate all inputs before reserving directories. No partial batch becomes runnable.
  for (const member of members) {
    const matches = taskSet.entries.filter(item => item.taskId === member.taskId);
    if (matches.length !== 1) throw fail('Missing or duplicated task identity.');
    const entry = matches[0];
    const files = {};
    for (const [name, digest] of Object.entries(entry.fileDigests)) {
      if (!/^[A-Za-z0-9_.-]+$/.test(name) || ['.', '..'].includes(name)) throw fail('Nonportable task input path.');
      const file = path.join(entry.directory, name);
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4 * 1024 * 1024) throw fail('Task file is not bounded regular text.');
      const bytes = await readFile(file);
      if (sha256(bytes) !== digest) throw fail(`Task file changed: ${member.taskId}/${name}`);
      files[name] = bytes.toString('utf8');
      if (!Buffer.from(files[name]).equals(bytes)) throw fail('Task source must be UTF-8.');
    }
    const specification = normalizeGenericMissionSpecification(entry.specification);
    assert.deepEqual(JSON.parse(files['mission.json']), entry.specification, 'task manifest/specification drift');
    if (specification.start || specification.executionMode !== 'generate-only'
      || specification.missionBudgetMs !== config.budgets.missionWallMs) throw fail('Task execution/budget differs from the frozen plan.');
    for (const item of specification.sourceFiles) if (!Object.hasOwn(files, item.path)) throw fail(`Undeclared/missing task file: ${member.taskId}/${item.path}`);
    if (!Object.hasOwn(files, specification.baselineFile)) throw fail('Missing independent baseline.');
    if (entry.validation?.baselineCases !== 24 || entry.validation?.initialCases !== 24) throw fail('Task preparation has not passed.');
    prepared.push({ ...member, files, specification });
  }
  await mkdir(rootDir); // exclusive, including after a failed earlier preparation
  const items = [];
  for (const { files, specification, ...member } of prepared) {
    const experimentId = `${member.taskId}-${member.condition}-${member.replicate}`;
    const configuration = { batchId, batch, ...member, taskSetDigest, systemSourceDigest: source.digest,
      executionConfigDigest: sha256(configBytes), specification, execution: config };
    const experiment = await createIndependentExperiment({ rootDir: path.join(rootDir, experimentId), experimentId,
      snapshotPath, snapshotDigest, files, configuration, condition: member.condition });
    items.push({ ...member, experimentId, rootDir: experiment.rootDir, manifestDigest: experiment.manifestDigest });
  }
  const manifest = { schemaVersion: 'operator-studio.local-harness-batch/v1', batchId, batch,
    createdAt: new Date().toISOString(), rootDir: path.resolve(rootDir), taskSetDigest,
    snapshotDigest, configDigest: sha256(configBytes), config, source, budget, items,
    heldOut: batch === 'foundation' ? taskSet.entries.map(item => item.taskId).filter(id => !taskSet.foundation.includes(id)) : [],
    execution: 'not_started', publicationEvidence: false };
  const bytes = jsonBytes(manifest);
  await writeFile(path.join(rootDir, 'batch.json'), bytes, { flag: 'wx' });
  await writeFile(path.join(rootDir, 'batch.identity.json'), jsonBytes({ sha256: sha256(bytes) }), { flag: 'wx' });
  return manifest;
}

export async function inspectBatch(rootDir) {
  const bytes = await readFile(path.join(rootDir, 'batch.json'));
  const identity = await readJson(path.join(rootDir, 'batch.identity.json'));
  if (sha256(bytes) !== identity.sha256) throw fail('Batch manifest changed.');
  const manifest = JSON.parse(bytes);
  if (manifest.schemaVersion !== 'operator-studio.local-harness-batch/v1' || manifest.rootDir !== path.resolve(rootDir)) throw fail('Batch root/schema mismatch.');
  const current = await captureSource();
  if (current.digest !== manifest.source.digest) throw fail('Production/task/test source changed; prepare a new batch version, keeping this attempt.');
  for (const item of manifest.items) {
    const experiment = await inspectIndependentExperiment(item);
    const config = experiment.manifest.configuration;
    if (config.batchId !== manifest.batchId || config.systemSourceDigest !== current.digest
      || config.taskId !== item.taskId || config.replicate !== item.replicate || config.condition !== item.condition
      || config.executionConfigDigest !== manifest.configDigest || config.taskSetDigest !== manifest.taskSetDigest
      || experiment.manifest.snapshot.sha256 !== manifest.snapshotDigest) throw fail('Batch/experiment binding mismatch.');
  }
  return manifest;
}
