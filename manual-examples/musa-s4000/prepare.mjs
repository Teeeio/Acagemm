import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.length !== 1 || !path.isAbsolute(args[0])) {
  throw new Error('Usage: node manual-examples/musa-s4000/prepare.mjs <new absolute attempt directory>');
}
const root = path.resolve(args[0]);
const repository = path.join(root, 'repository');
const missionSpecPath = path.join(root, 'mission.json');
const configPath = path.join(root, 'lean.json');
const mission = JSON.parse(await readFile(new URL('./mission.template.json', import.meta.url), 'utf8'));
await mkdir(root);
await mkdir(repository);
for (const file of ['run.py', 'oracle.py']) {
  await copyFile(new URL('./' + file, import.meta.url), path.join(repository, file));
}
const git = (...command) => execFileSync('git', command, { cwd: repository, stdio: 'inherit' });
git('init', '-q');
git('add', '--', 'run.py', 'oracle.py');
git('-c', 'user.name=Acagemm example', '-c', 'user.email=acagemm@local.invalid',
  '-c', 'core.hooksPath=.git/no-example-hooks', '-c', 'commit.gpgSign=false', 'commit', '-q', '-m', 'Freeze S4000 affine smoke inputs');
const writeJson = (name, data) => writeFile(name, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
await writeJson(missionSpecPath, { ...mission, repository, projectRoot: root });
await writeJson(configPath, {
  schemaVersion: 'acagemm.lean-iteration-run/v1',
  missionSpecPath,
  runRoot: path.join(root, 'evidence'),
  ownerDeadlineAt: new Date(Date.now() + mission.missionBudgetMs + 120_000).toISOString(),
  pollIntervalMs: 1_000,
  requestTimeoutMs: 20_000,
  releaseTimeoutMs: 60_000,
});
console.log(configPath);
