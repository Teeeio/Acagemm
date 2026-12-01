import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, link } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { inspectMissionSources, listMissionSourceDirectory, stageMissionSources } from '../tools/local-c500-tester/mission-sources.mjs';

const home = await mkdtemp(path.join(os.tmpdir(), 'mission-materials-'));
try {
  const source = path.join(home, '算子 素材');
  await mkdir(path.join(source, 'deps'), { recursive: true });
  await mkdir(path.join(source, '.git'));
  await mkdir(path.join(source, 'node_modules'));
  await writeFile(path.join(source, 'run.py'), '# selected implementation\n');
  await writeFile(path.join(source, 'deps', 'helper.py'), '# helper\n');
  await writeFile(path.join(source, '.git', 'config'), 'never copied');
  await writeFile(path.join(source, 'node_modules', 'large'), Buffer.alloc(3 * 1024 * 1024));
  const listing = await listMissionSourceDirectory(source);
  assert.deepEqual(listing.entries.map((entry) => entry.name), ['deps', 'run.py']);
  const original = await readFile(path.join(source, 'run.py'));
  const preview = await inspectMissionSources([source, path.join(source, 'run.py')]);
  assert.deepEqual(preview.files.map((file) => file.path), ['deps/helper.py', 'run.py']);
  const stagingHome = path.join(home, 'staging');
  const oldGitDirectory = process.env.GIT_DIR;
  const oldGitIndex = process.env.GIT_INDEX_FILE;
  let staged;
  try {
    process.env.GIT_DIR = path.join(home, 'must-not-write-here.git');
    process.env.GIT_INDEX_FILE = path.join(home, 'must-not-write-index');
    staged = await stageMissionSources(stagingHome, preview.selections, preview.files);
  } finally {
    if (oldGitDirectory === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = oldGitDirectory;
    if (oldGitIndex === undefined) delete process.env.GIT_INDEX_FILE; else process.env.GIT_INDEX_FILE = oldGitIndex;
  }
  assert.equal((await readdir(home)).some((name) => name.startsWith('must-not-write')), false, 'inherited Git redirection cannot affect source or external paths');
  assert.deepEqual(await readFile(path.join(staged.repository, 'run.py')), original);
  assert.equal(await readFile(path.join(staged.repository, 'deps/helper.py'), 'utf8'), '# helper\n');
  const git = (args) => execFileSync('git', args, { cwd: staged.repository, encoding: 'utf8', windowsHide: true });
  assert.equal(git(['status', '--porcelain']), '');
  await writeFile(path.join(staged.repository, 'run.py'), '# changed managed snapshot');
  await staged.cleanup();
  assert.deepEqual(await readFile(path.join(source, 'run.py')), original, 'source is never modified');
  assert.deepEqual(await readdir(stagingHome), []);
  await writeFile(path.join(source, 'run.py'), '# changed source');
  await assert.rejects(stageMissionSources(stagingHome, preview.selections, preview.files), /自选择后已变化/);
  assert.deepEqual(await readdir(stagingHome), [], 'stale intake does not create a staging folder');

  const empty = await stageMissionSources(stagingHome, [], []);
  assert.match(await readFile(path.join(empty.repository, 'run.py'), 'utf8'), /NotImplementedError/);
  assert.deepEqual((await readdir(empty.repository)).sort(), ['.git', 'run.py']);
  await empty.cleanup();
  const duplicate = path.join(home, 'other');
  await mkdir(duplicate);
  await writeFile(path.join(duplicate, 'run.py'), '# other');
  await assert.rejects(inspectMissionSources([source, duplicate]), /路径冲突/);
  await assert.rejects(inspectMissionSources([path.join(source, 'node_modules')]), /不导入/);
  await writeFile(path.join(home, 'oversized.py'), Buffer.alloc(2 * 1024 * 1024 + 1));
  await assert.rejects(inspectMissionSources([path.join(home, 'oversized.py')]), /2 MiB/);
  const many = path.join(home, 'many');
  await mkdir(many);
  for (let index = 0; index < 65; index++) await writeFile(path.join(many, `${index}.py`), '');
  await assert.rejects(inspectMissionSources([many]), /64 个文件/);
  await mkdir(path.join(home, 'case'));
  await writeFile(path.join(home, 'case', 'Run.py'), '# wrong casing');
  await assert.rejects(inspectMissionSources([path.join(home, 'case')]), /系统入口/);
  const junction = path.join(home, 'linked');
  await symlink(source, junction, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(inspectMissionSources([junction]), /不支持链接/);
  await rm(junction, { recursive: false });
  const hard = path.join(home, 'hard.py');
  await link(path.join(source, 'run.py'), hard);
  await assert.rejects(inspectMissionSources([hard]), /不支持链接/);
  await rm(hard);
  assert.deepEqual(await readdir(stagingHome), []);
  console.log('Mission materials: files/folders, nested paths, exact bytes, empty scaffold, cleanup, collision/limits/links/stale selection passed.');
} finally {
  assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
