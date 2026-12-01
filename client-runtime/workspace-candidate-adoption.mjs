import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';

const schema = 'operator-studio.repository-adoption-base/v1';
const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const fail = (code, message) => { throw Object.assign(new Error(message), { code, status: 409 }); };
const oid = value => typeof value === 'string' && /^[a-f0-9]{40,64}$/.test(value);

// Adapter-private implementation of the Workspace Manager's public ports.
export function createCandidateRepositoryAdoption({ git, captureDiff, inspect }) {
  const run = (args, cwd, extra = {}) => git([
    '-c', 'core.hooksPath=', '-c', 'core.fsmonitor=false', '-c', 'maintenance.auto=false',
    '-c', 'gc.auto=0', '-c', 'user.name=Operator Studio',
    '-c', 'user.email=operator-studio@local.invalid', ...args,
  ], cwd, { maxBuffer: 16 * 1024 * 1024, ...extra });
  const value = async (args, cwd, extra) => (await run(args, cwd, extra)).stdout.trim();
  const clean = async repository => {
    const info = await inspect(repository, { refresh: true });
    if (!info.ready) fail('ITERATION_REPOSITORY_UNAVAILABLE', 'Iteration Repository is unavailable.');
    if (info.dirty) fail('ITERATION_REPOSITORY_DIRTY', 'Iteration Repository has uncommitted changes.');
  };
  const treeFromPatch = async (workspace, head, patch) => {
    const parent = path.dirname(path.resolve(workspace));
    const scratch = await mkdtemp(path.join(parent, 'adoption-index-'));
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') };
    try {
      await run(['read-tree', head], workspace, { env });
      if (patch.trim()) await run(['apply', '--cached', '--binary', '-'], workspace, { env, input: patch });
      return await value(['write-tree'], workspace, { env });
    } finally {
      const relative = path.relative(parent, path.resolve(scratch));
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Invalid owned adoption scratch path.');
      await rm(scratch, { recursive: true, force: true });
    }
  };
  const captureAdoptionBase = async ({ workspace, repository }) => {
    if (![workspace, repository].every(p => typeof p === 'string' && path.isAbsolute(p))) {
      fail('ITERATION_REPOSITORY_BASE_REQUIRED', 'Managed adoption needs absolute Workspace and Repository paths.');
    }
    await clean(repository);
    const repositoryHead = await value(['rev-parse', 'HEAD'], repository);
    const repositoryTree = await value(['rev-parse', 'HEAD^{tree}'], repository);
    const workspaceHead = await value(['rev-parse', 'HEAD'], workspace);
    const workspaceTree = await value(['rev-parse', 'HEAD^{tree}'], workspace);
    const manifest = await captureDiff(workspace);
    const stableTree = await treeFromPatch(workspace, workspaceHead, manifest.diff);
    if (![workspaceTree, stableTree].includes(repositoryTree)) {
      fail('ITERATION_REPOSITORY_BASELINE_DIVERGED', 'Repository is neither the Workspace baseline nor its stable candidate.');
    }
    if (repositoryHead !== await value(['rev-parse', 'HEAD'], repository)
      || workspaceHead !== await value(['rev-parse', 'HEAD'], workspace)
      || manifest.digest !== (await captureDiff(workspace)).digest) {
      fail('ITERATION_REPOSITORY_BASELINE_DIVERGED', 'Source changed while capturing the generation base.');
    }
    return { schemaVersion: schema, workspace, repository, workspaceHead, workspaceTree,
      repositoryHead, repositoryTree, stableTree, stableDigest: manifest.digest };
  };
  const adopt = async ({ repository, patchPath, candidateId, expectedPatchDigest, adoptionBase: base }) => {
    if (!base || base.schemaVersion !== schema || !oid(base.workspaceHead) || !oid(base.repositoryHead)
      || !oid(base.repositoryTree) || !oid(base.workspaceTree)
      || typeof base.workspace !== 'string' || !path.isAbsolute(base.workspace)
      || path.resolve(base.repository) !== path.resolve(repository)
      || !/^sha256:[a-f0-9]{64}$/.test(expectedPatchDigest || '')) {
      fail('ITERATION_REPOSITORY_BASE_REQUIRED', 'Candidate lacks a frozen generation/adoption base; regenerate explicitly.');
    }
    const patchBytes = await readFile(patchPath);
    if (digest(patchBytes) !== expectedPatchDigest) fail('ITERATION_REPOSITORY_CANDIDATE_CHANGED', 'Candidate patch bytes changed after admission.');
    const workspace = base.workspace;
    if (await value(['rev-parse', 'HEAD'], workspace) !== base.workspaceHead
      || await value(['rev-parse', 'HEAD^{tree}'], workspace) !== base.workspaceTree) {
      fail('ITERATION_REPOSITORY_BASELINE_DIVERGED', 'Workspace Git base changed after generation started.');
    }
    const checkWorkspace = async () => {
      const manifest = await captureDiff(workspace, { readOnly: true });
      if (manifest.digest !== expectedPatchDigest || manifest.untrackedFiles.length) {
        fail('ITERATION_REPOSITORY_CANDIDATE_CHANGED', 'Workspace no longer contains exactly the admitted candidate.');
      }
    };
    await checkWorkspace();
    await clean(repository);
    const targetTree = await treeFromPatch(workspace, base.workspaceHead, patchBytes.toString('utf8'));
    // All tracked bytes and modes are checked against the actual tested Workspace,
    // including unchanged dependencies. No filters, fuzzy merge or worktree reset.
    const entries = (await value(['ls-tree', '-r', '-z', targetTree], workspace)).split('\0').filter(Boolean);
    const verifyFiles = async (directory, code) => {
      const physicalRoot = await realpath(directory);
      for (const entry of entries) {
        const separator = entry.indexOf('\t');
        const metadata = entry.slice(0, separator), file = entry.slice(separator + 1);
        const [mode, type, object] = metadata.split(' ');
        if (!['100644', '100755'].includes(mode) || type !== 'blob') fail('ITERATION_REPOSITORY_SOURCE_UNSUPPORTED', 'Only ordinary candidate files may be adopted.');
        const target = path.join(directory, file), info = await lstat(target);
        const relative = path.relative(physicalRoot, await realpath(target));
        if (!info.isFile() || info.isSymbolicLink() || relative.startsWith('..') || path.isAbsolute(relative)) {
          fail('ITERATION_REPOSITORY_SOURCE_UNSUPPORTED', 'Candidate source must stay inside the ordinary Workspace.');
        }
        const expected = (await run(['cat-file', 'blob', object], workspace, { encoding: 'buffer' })).stdout;
        if (!(await readFile(target)).equals(expected)) fail(code, `Raw bytes differ from the admitted candidate: ${file}`);
      }
    };
    await verifyFiles(workspace, 'ITERATION_REPOSITORY_CANDIDATE_CHANGED');
    const subject = `Operator Studio adopt ${candidateId}`;
    const head = await value(['rev-parse', 'HEAD'], repository);
    const headTree = await value(['rev-parse', 'HEAD^{tree}'], repository);
    if (head !== base.repositoryHead) {
      const parents = await value(['show', '-s', '--format=%P', head], repository);
      const title = await value(['show', '-s', '--format=%s', head], repository);
      if (parents === base.repositoryHead && headTree === targetTree && title === subject) {
        return { repository, candidateId, previousHead: base.repositoryHead, commit: head, tree: targetTree,
          patchDigest: expectedPatchDigest, adoptedAt: new Date().toISOString(), alreadyApplied: true };
      }
      fail('ITERATION_REPOSITORY_BASELINE_DIVERGED', 'Repository HEAD changed after generation started.');
    }
    if (headTree !== base.repositoryTree) fail('ITERATION_REPOSITORY_BASELINE_DIVERGED', 'Repository tree differs from the frozen generation base.');
    // Transport only local content-addressed objects. No branch, remote, Workspace
    // HEAD, real index or files are changed in the Mission Workspace.
    const objectCommit = await value(['commit-tree', targetTree, '-p', base.workspaceHead], workspace, { input: `${subject}\n` });
    await run(['-c', 'protocol.file.allow=always', 'fetch', '--no-tags', '--no-write-fetch-head',
      '--no-recurse-submodules', '--no-auto-maintenance', '--', workspace, objectCommit], repository);
    const delta = (await run(['diff', '--binary', '--full-index', '--no-ext-diff', head, targetTree, '--'], repository)).stdout;
    const commit = await value(['commit-tree', targetTree, '-p', head], repository, { input: `${subject}\n` });
    await checkWorkspace();
    await clean(repository);
    if (await value(['rev-parse', 'HEAD'], repository) !== head) fail('ITERATION_REPOSITORY_BASELINE_DIVERGED', 'Repository HEAD changed before adoption.');
    // --index binds exact preimage blobs; no 3-way, recount, reset or force fallback.
    if (delta) {
      await run(['apply', '--check', '--index', '--binary', '-'], repository, { input: delta });
      await run(['apply', '--index', '--binary', '-'], repository, { input: delta });
    }
    if (await value(['write-tree'], repository) !== targetTree) fail('ITERATION_REPOSITORY_ADOPTION_INCOMPLETE', 'Staged adoption tree differs; preserve it for explicit recovery.');
    await verifyFiles(repository, 'ITERATION_REPOSITORY_ADOPTION_INCOMPLETE');
    // Compare-and-swap prevents overwriting a concurrent commit. On interruption
    // or conflict keep visible changes; never reset someone else's work.
    await run(['update-ref', 'HEAD', commit, head], repository);
    await inspect(repository, { refresh: true });
    return { repository, candidateId, previousHead: head, commit, tree: targetTree,
      patchDigest: expectedPatchDigest, adoptedAt: new Date().toISOString() };
  };
  return { captureAdoptionBase, adopt };
}
