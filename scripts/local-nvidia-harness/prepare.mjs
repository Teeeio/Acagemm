// Preparation only. No Runtime, model, tests, Git mutation or existing-file replacement.
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { TASKS, buildTask } from './tasks.mjs';

const root = process.argv[2];
const args = process.argv.slice(3);
const requestedIds = [];
const options = {};
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (['--suite', '--target', '--time-budget-ms'].includes(arg)) {
    if (Object.hasOwn(options, arg) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing or duplicate ${arg}`);
    options[arg] = args[++index];
  } else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
  else requestedIds.push(arg);
}
const suite = options['--suite'] || 'original';
if (!['original', 'capability'].includes(suite)) throw new Error('Suite must be original or capability.');
if (suite === 'original' && (options['--target'] || options['--time-budget-ms'])) throw new Error('Target/budget overrides are limited to the new capability suite; original OP01–OP20 remain unchanged.');
const capability = suite === 'capability' ? await import('./capability-tasks.mjs') : null;
const taskSet = capability ? capability.CAPABILITY_TASKS : TASKS;
const builder = capability ? capability.buildCapabilityTask : buildTask;
const missionBudgetMs = Number(options['--time-budget-ms'] || 3600000);
if (capability && (!Number.isSafeInteger(missionBudgetMs) || missionBudgetMs <= 0)) throw new Error('Time budget must be a positive integer in milliseconds.');
if (new Set(requestedIds).size !== requestedIds.length || requestedIds.some(id => !taskSet.some(task => task.id === id))) {
  throw new Error(`Task IDs must be unique members of ${capability ? 'CA01–CA24' : 'OP01–OP20'}.`);
}
const selected = requestedIds.length ? taskSet.filter(task => requestedIds.includes(task.id)) : taskSet;
if (!root || !path.isAbsolute(root) || path.resolve(root) === path.parse(root).root) {
  throw new Error('Provide a new, absolute, non-root output directory.');
}
await mkdir(root); // exclusive directory; a previous attempt remains evidence
const entries = [];
for (const task of selected) {
  const directory = path.join(root, task.id);
  await mkdir(directory);
  const built = builder(task.id, directory, { target: options['--target'] || 'C500', missionBudgetMs });
  const hashes = {};
  for (const [name, content] of Object.entries(built.files)) {
    await writeFile(path.join(directory, name), content, { flag: 'wx', encoding: 'utf8' });
    hashes[name] = createHash('sha256').update(content).digest('hex');
  }
  const content = JSON.stringify(built.specification, null, 2) + '\n';
  await writeFile(path.join(directory, 'mission.json'), content, { flag: 'wx' });
  hashes['mission.json'] = createHash('sha256').update(content).digest('hex');
  entries.push({ taskId: task.id, operator: task.operator, language: task.language, files: hashes,
    ...(capability ? { suite, seedLanguage: task.seedLanguage, category: built.category, difficulty: built.difficulty,
      boundaries: built.boundaries, provenance: built.provenance, repeatSelected: capability.CAPABILITY_REPEATS.includes(task.id) } : {}),
    ready: false, execution: 'not_run', acceptance: 'not_verified' });
}
await writeFile(path.join(root, 'tasks.json'), JSON.stringify({ schemaVersion: 'operator-studio.harness-task-preparation/v1',
  preparedAt: new Date().toISOString(), root, entries,
  ...(capability ? { suite, repeats: capability.CAPABILITY_REPEATS, candidateLimit: 10, checkpoints: [1, 3, 5, 10],
    target: options['--target'] || 'C500', missionBudgetMs, hardwareReadiness: 'not_checked' } : {}) }, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ root, tasks: entries.length, status: 'prepared_inputs_only', optimizationRuns: 0 }));
