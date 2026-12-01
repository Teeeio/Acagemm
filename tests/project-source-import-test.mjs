// Integration: real temporary Git repositories; no model, hardware or network.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createWorkspaceManager } from '../client-runtime/workspace-manager.mjs';
import { createProjectsService } from '../client-runtime/application/projects-service.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { ensureProjectLayout, missionSourceDirFor, workspaceDirForMission } from '../client-runtime/state-workspace.mjs';

const started = performance.now();
const exec = promisify(execFile);
const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'operator-source-import-')));
const git = (cwd, args) => exec('git', ['-c', 'core.autocrlf=false', '-c', 'core.fsmonitor=false', ...args], { cwd, windowsHide: true, timeout: 20_000 });
const manager = createWorkspaceManager();
const source = path.join(temp, '原始代码');
const exists = async (file) => lstat(file).then(() => true, () => false);
const tree = async (root) => {
  const result = {};
  const visit = async (directory, prefix = '') => {
    for (const name of (await readdir(directory)).sort()) {
      const file = path.join(directory, name);
      const info = await lstat(file);
      const relative = prefix + name;
      if (info.isSymbolicLink()) result[relative] = `link:${await readlink(file)}`;
      else if (info.isDirectory()) { result[`${relative}/`] = 'directory'; await visit(file, `${relative}/`); }
      else result[relative] = `${info.mode}:${createHash('sha256').update(await readFile(file)).digest('hex')}`;
    }
  };
  await visit(root);
  return result;
};
let count = 0;
const check = async (name, run) => {
  const begin = performance.now();
  await run(); count += 1;
  console.log(`[project-source-import] PASS ${name} (${(performance.now() - begin).toFixed(0)} ms)`);
};
const reject = async (input, code, workspace = manager) => assert.rejects(workspace.importSourceRepository(input), (error) => {
  assert.equal(error.code, code, error.stack); return true;
});
try {
  await mkdir(source);
  await git(source, ['init']);
  await git(source, ['config', 'user.name', 'Import Test']);
  await git(source, ['config', 'user.email', 'import-test@local.invalid']);
  await writeFile(path.join(source, '.gitignore'), 'ignored/\n*.cache\n');
  await writeFile(path.join(source, 'kernel.py'), '# committed\n');
  await writeFile(path.join(source, 'deleted.py'), '# deleted later\n');
  await writeFile(path.join(source, 'staged-delete.py'), '# staged deletion\n');
  await writeFile(path.join(source, 'tracked.cache'), 'tracked even though ignored\n');
  await git(source, ['add', '-f', '.']);
  await git(source, ['commit', '-m', 'original']);
  const originalHead = (await git(source, ['rev-parse', 'HEAD'])).stdout.trim();
  await writeFile(path.join(source, 'kernel.py'), '# staged version\n');
  await git(source, ['add', 'kernel.py']);
  await writeFile(path.join(source, 'kernel.py'), '# latest unstaged version\r\n');
  await rm(path.join(source, 'deleted.py'));
  await git(source, ['rm', 'staged-delete.py']);
  await writeFile(path.join(source, '新算子.py'), '# untracked\n');
  await mkdir(path.join(source, 'ignored'));
  await writeFile(path.join(source, 'ignored', 'secret.txt'), 'ignored content');
  await writeFile(path.join(source, 'untracked.cache'), 'ignored untracked');
  // If import uses status/add/checkout or source hooks, this creates a sentinel.
  const sentinel = path.join(temp, 'repository-script-executed');
  await writeFile(path.join(source, 'filter.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(sentinel)},'executed');process.stdin.pipe(process.stdout);`);
  await writeFile(path.join(source, '.gitattributes'), '*.py filter=unsafe text eol=lf\n');
  await git(source, ['config', 'filter.unsafe.clean', 'node filter.cjs']);
  await git(source, ['config', 'filter.unsafe.smudge', 'node filter.cjs']);
  await git(source, ['config', 'core.fsmonitor', 'node filter.cjs']);
  const original = await tree(source);

  let imported;
  const target = path.join(temp, '受管项目');
  await check('dirty/untracked/deletions/ignored and original .git unchanged', async () => {
    imported = await manager.importSourceRepository({ sourceRepository: source, root: target });
    assert.equal(imported.sourceImport.repository, source);
    assert.equal(imported.sourceImport.head, originalHead);
    assert.equal(imported.sourceImport.dirty, true);
    assert.match(imported.sourceImport.snapshotDigest, /^sha256:[a-f0-9]{64}$/);
    assert.equal(await readFile(path.join(imported.repository, 'kernel.py'), 'utf8'), '# latest unstaged version\r\n');
    assert.equal(await readFile(path.join(imported.repository, '新算子.py'), 'utf8'), '# untracked\n');
    for (const absent of ['deleted.py', 'staged-delete.py', 'ignored', 'untracked.cache']) assert.equal(await exists(path.join(imported.repository, absent)), false);
    assert.equal(await exists(path.join(imported.repository, 'tracked.cache')), true);
    assert.equal((await git(imported.repository, ['status', '--porcelain'])).stdout, '');
    assert.equal((await git(imported.repository, ['show', 'HEAD:kernel.py'])).stdout, '# latest unstaged version\r\n');
    assert.equal((await git(imported.repository, ['rev-list', '--count', 'HEAD'])).stdout.trim(), '1');
    assert.deepEqual(await tree(source), original);
    assert.equal(await exists(sentinel), false);
  });
  await check('public import to managed snapshot preserves raw bytes and indexed executable modes', async () => {
    const executableSource = path.join(temp, 'executable-source'); await mkdir(executableSource);
    await git(executableSource, ['init']);
    await git(executableSource, ['config', 'core.filemode', 'false']);
    await git(executableSource, ['config', 'user.name', 'Import Test']);
    await git(executableSource, ['config', 'user.email', 'import-test@local.invalid']);
    await writeFile(path.join(executableSource, 'run.py'), '# raw CRLF\r\n');
    await writeFile(path.join(executableSource, '.gitattributes'), '*.py text eol=lf\n');
    await writeFile(path.join(executableSource, '.gitignore'), '*.cache\n');
    await writeFile(path.join(executableSource, 'tracked.cache'), 'tracked ignored bytes');
    await git(executableSource, ['add', 'run.py']);
    await git(executableSource, ['add', '-f', 'tracked.cache']);
    await git(executableSource, ['update-index', '--chmod=+x', 'run.py']);
    await git(executableSource, ['commit', '-m', 'executable baseline']);
    if (process.platform !== 'win32') await chmod(path.join(executableSource, 'run.py'), 0o755);
    const importedExecutable = await manager.importSourceRepository({ sourceRepository: executableSource, root: path.join(temp, 'executable-project') });
    await git(importedExecutable.repository, ['config', 'core.filemode', 'false']);
    // Emulate a filesystem reporting a different physical bit from the retained Git mode.
    if (process.platform !== 'win32') await chmod(path.join(importedExecutable.repository, 'run.py'), 0o644);
    const workspace = path.join(temp, 'executable-workspace');
    await manager.ensure({ missionId: 'MIS_EXECUTABLE_IMPORT', target: workspace, repository: importedExecutable.repository, mode: 'snapshot' });
    const treeId = async directory => (await git(directory, ['rev-parse', 'HEAD^{tree}'])).stdout.trim();
    assert.equal(await treeId(workspace), await treeId(importedExecutable.repository));
    assert.match((await git(workspace, ['ls-tree', 'HEAD', 'run.py'])).stdout, /^100755 /);
    assert.equal(await readFile(path.join(workspace, 'run.py'), 'utf8'), '# raw CRLF\r\n');
    assert.equal(await readFile(path.join(workspace, 'tracked.cache'), 'utf8'), 'tracked ignored bytes');
    await manager.captureAdoptionBase({ workspace, repository: importedExecutable.repository });
    // A genuine Git mode divergence still fails the exact tree admission.
    await git(importedExecutable.repository, ['update-index', '--chmod=-x', 'run.py']);
    await git(importedExecutable.repository, ['commit', '-m', 'different executable contract']);
    await assert.rejects(manager.captureAdoptionBase({ workspace, repository: importedExecutable.repository }), error => error.code === 'ITERATION_REPOSITORY_BASELINE_DIVERGED');
    await writeFile(path.join(importedExecutable.repository, 'run.py'), '# staged\n');
    await git(importedExecutable.repository, ['add', 'run.py']);
    await git(importedExecutable.repository, ['update-index', '--chmod=+x', 'run.py']);
    await writeFile(path.join(importedExecutable.repository, 'run.py'), '# actual unstaged CRLF\r\n');
    const dirtyWorkspace = path.join(temp, 'dirty-executable-workspace');
    await manager.ensure({ missionId: 'MIS_DIRTY_EXECUTABLE', target: dirtyWorkspace, repository: importedExecutable.repository, mode: 'snapshot' });
    assert.equal(await readFile(path.join(dirtyWorkspace, 'run.py'), 'utf8'), '# actual unstaged CRLF\r\n');
    assert.match((await git(dirtyWorkspace, ['ls-tree', 'HEAD', 'run.py'])).stdout, /^100755 /);
    assert.equal((await git(dirtyWorkspace, ['status', '--porcelain'])).stdout, '');
  });
  await check('existing target and registered project are never overwritten', async () => {
    const before = await tree(target);
    await reject({ sourceRepository: source, root: target }, 'PROJECT_IMPORT_TARGET_NOT_EMPTY');
    assert.deepEqual(await tree(target), before);
    const registered = path.join(temp, 'registered-but-missing');
    await reject({ sourceRepository: source, root: registered, registeredRoots: [registered] }, 'PROJECT_IMPORT_PROJECT_EXISTS');
    assert.equal(await exists(registered), false);
  });
  await check('relative/non-Git/nested-source and overlapping paths refused', async () => {
    await reject({ sourceRepository: 'relative', root: path.join(temp, 'bad') }, 'PROJECT_SOURCE_NOT_ABSOLUTE');
    await reject({ sourceRepository: source, root: 'relative' }, 'PROJECT_ROOT_NOT_ABSOLUTE');
    await reject({ sourceRepository: temp, root: path.join(temp, 'bad') }, 'PROJECT_IMPORT_PATH_OVERLAP');
    const notGit = path.join(temp, 'not-git'); await mkdir(notGit);
    await reject({ sourceRepository: notGit, root: path.join(temp, 'bad') }, 'PROJECT_SOURCE_NOT_GIT');
    await reject({ sourceRepository: path.join(source, 'ignored'), root: path.join(temp, 'bad') }, 'PROJECT_SOURCE_NOT_GIT');
    await reject({ sourceRepository: source, root: path.join(source, 'child') }, 'PROJECT_IMPORT_PATH_OVERLAP');
    await reject({ sourceRepository: source, root: temp }, 'PROJECT_IMPORT_PATH_OVERLAP');
    await reject({ sourceRepository: source, root: source }, 'PROJECT_IMPORT_PATH_OVERLAP');
  });
  await check('source and destination directory links refused', async () => {
    const outside = path.join(temp, 'outside'); await mkdir(outside);
    await writeFile(path.join(outside, 'external.py'), 'external');
    const link = path.join(source, 'external-link');
    await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    const before = await tree(source);
    await reject({ sourceRepository: source, root: path.join(temp, 'link-import') }, 'PROJECT_IMPORT_LINK_UNSUPPORTED');
    assert.deepEqual(await tree(source), before);
    await rm(link);
    const destinationLink = path.join(temp, 'destination-link');
    await symlink(outside, destinationLink, process.platform === 'win32' ? 'junction' : 'dir');
    await reject({ sourceRepository: source, root: path.join(destinationLink, 'project') }, 'PROJECT_IMPORT_LINK_UNSUPPORTED');
    assert.equal(await exists(path.join(outside, 'project')), false);
  });
  await check('submodules and Git symlink entries refused', async () => {
    await git(source, ['update-index', '--add', '--cacheinfo', `160000,${originalHead},dependency`]);
    await reject({ sourceRepository: source, root: path.join(temp, 'submodule') }, 'PROJECT_IMPORT_SUBMODULE_UNSUPPORTED');
    await git(source, ['update-index', '--force-remove', 'dependency']);
    const blob = (await git(source, ['hash-object', '-w', '--no-filters', 'kernel.py'])).stdout.trim();
    await git(source, ['update-index', '--add', '--cacheinfo', `120000,${blob},link.py`]);
    await reject({ sourceRepository: source, root: path.join(temp, 'symlink') }, 'PROJECT_IMPORT_LINK_UNSUPPORTED');
    await git(source, ['update-index', '--force-remove', 'link.py']);
  });
  await check('file-count and byte limits refuse without creating a target', async () => {
    for (const sourceImportLimits of [{ maxFiles: 2 }, { maxBytes: 10 }, { maxFileBytes: 10 }]) {
      const destination = path.join(temp, 'limited');
      await reject({ sourceRepository: source, root: destination }, 'PROJECT_IMPORT_LIMIT_EXCEEDED', createWorkspaceManager({ sourceImportLimits }));
      assert.equal(await exists(destination), false);
    }
  });
  await check('partial clones and shared object stores refused without network', async () => {
    await git(source, ['config', 'extensions.partialClone', 'origin']);
    await reject({ sourceRepository: source, root: path.join(temp, 'partial-clone') }, 'PROJECT_IMPORT_GIT_LAYOUT_UNSUPPORTED');
    await git(source, ['config', '--unset', 'extensions.partialClone']);
    const alternates = path.join(source, '.git', 'objects', 'info', 'alternates');
    await writeFile(alternates, `${path.join(temp, 'external-objects')}\n`);
    await reject({ sourceRepository: source, root: path.join(temp, 'shared-objects') }, 'PROJECT_IMPORT_GIT_LAYOUT_UNSUPPORTED');
    await rm(alternates);
  });
  await check('numeric Git failure yields stable error and rolls back', async () => {
    const failing = createWorkspaceManager({ execFileImpl(command, args, options, callback) {
      return execFile(command, args, options, (error, stdout, stderr) => {
        callback(args.includes('commit-tree') ? Object.assign(new Error('injected Git failure'), { code: 1 }) : error, stdout, stderr);
      });
    } });
    const destination = path.join(temp, 'git-failure');
    const before = await tree(source);
    await reject({ sourceRepository: source, root: destination }, 'PROJECT_IMPORT_FAILED', failing);
    assert.equal(await exists(destination), false);
    assert.deepEqual(await tree(source), before);
  });
  await check('source drift after copy rolls back only the owned target', async () => {
    let changed = false;
    const drifting = createWorkspaceManager({ execFileImpl(command, args, options, callback) {
      return execFile(command, args, options, async (error, stdout, stderr) => {
        if (!changed && args.includes('commit-tree')) {
          changed = true;
          await writeFile(path.join(source, 'kernel.py'), '# edited while importing\n');
        }
        callback(error, stdout, stderr);
      });
    } });
    const destination = path.join(temp, 'drifting');
    await reject({ sourceRepository: source, root: destination }, 'PROJECT_IMPORT_SOURCE_CHANGED', drifting);
    assert.equal(changed, true);
    assert.equal(await exists(destination), false);
    assert.equal(await readFile(path.join(source, 'kernel.py'), 'utf8'), '# edited while importing\n');
  });
  await check('service persists real source identity and three-layer descriptor', async () => {
    let saved = { projects: [], missions: [], events: [] };
    const projectState = createMissionProjectState({ rootDir: temp, workspaceDir: temp, workspaceDirForMission, missionSourceDirFor });
    const service = createProjectsService({
      loadState: async () => saved, persistState: async (state) => { saved = structuredClone(state); return state; },
      ensureProjectLayout, workspaceDirForMission, workspace: manager, filesystem: {}, projectState,
    });
    const destination = path.join(temp, 'service-import');
    await mkdir(destination); // Existing empty directories are permitted.
    const before = await tree(source);
    const result = await service.importSource({ sourceRepository: source, root: destination, name: 'Imported kernel' });
    assert.equal(result.project.name, 'Imported kernel');
    assert.equal(result.project.layout, 'three-layer');
    assert.equal(saved.projects[0].sourceImport.snapshotDigest, result.project.sourceImport.snapshotDigest);
    const descriptor = JSON.parse(await readFile(path.join(destination, '.operator-studio', 'project.json'), 'utf8'));
    assert.equal(descriptor.projectId, result.project.id);
    assert.deepEqual(await readdir(path.join(destination, 'sources')), []);
    await assert.rejects(service.importSource({ sourceRepository: source, root: destination }), { code: 'PROJECT_IMPORT_PROJECT_EXISTS' });
    assert.equal(saved.projects.length, 1);
    assert.deepEqual(await tree(source), before);
    assert.equal(await exists(sentinel), false);
  });
  await check('layout failure leaves no registration or target debris', async () => {
    const state = { projects: [], missions: [] };
    const service = createProjectsService({
      loadState: async () => state, persistState: async () => { throw new Error('must not persist'); },
      ensureProjectLayout: async () => { throw new Error('layout failed'); }, workspaceDirForMission,
      workspace: manager, filesystem: {},
      projectState: { createProject: (snapshot, input) => { snapshot.projects.push(input); return input; },
        deleteProject() {}, selectProject() {}, updateProject() {} },
    });
    const destination = path.join(temp, 'layout-failure'); await mkdir(destination);
    const before = await tree(source);
    await assert.rejects(service.importSource({ sourceRepository: source, root: destination }), /layout failed/);
    assert.deepEqual(await readdir(destination), []);
    assert.deepEqual(state.projects, []);
    assert.deepEqual(await tree(source), before);
  });
  console.log(`[project-source-import] ${count} integration cases passed (${((performance.now() - started) / 1000).toFixed(2)} s)`);
} finally {
  // temp is an OS-created, canonical absolute directory owned by this test.
  assert.equal(path.basename(temp).startsWith('operator-source-import-'), true);
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
