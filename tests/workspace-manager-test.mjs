import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createWorkspaceManager } from '../client-runtime/workspace-manager.mjs';

const execFileAsync = promisify(execFile);
const root = await mkdtemp(path.join(os.tmpdir(), 'operator-workspaces-'));
const manager = createWorkspaceManager();

try {
  const template = path.join(root, 'template');
  await mkdir(template, { recursive: true });
  await writeFile(path.join(template, 'kernel.cu'), '// baseline\n', 'utf8');
  // A restored dependency must not join the frozen candidate's changedFiles.
  // This reproduces pending-feedback without weakening its exact file-list check.
  const statTemplate = path.join(root, 'stat-template'), statTarget = path.join(root, 'stat-workspace');
  await mkdir(statTemplate); await writeFile(path.join(statTemplate, 'run.py'), '# baseline\n');
  await writeFile(path.join(statTemplate, 'helper.py'), '# original helper\n');
  await writeFile(path.join(statTemplate, 'space name.py'), '# rename source\n');
  await writeFile(path.join(statTemplate, 'binary.dat'), Buffer.from([0, 1, 2, 3]));
  await manager.ensure({ missionId: 'MIS_STAT', target: statTarget, repository: 'fixture', template: statTemplate });
  await writeFile(path.join(statTarget, 'run.py'), '# candidate\n');
  const statFrozen = await manager.captureDiff(statTarget);
  await writeFile(path.join(statTarget, 'helper.py'), '# changed helper\n');
  assert.ok((await manager.captureDiff(statTarget, { readOnly: true })).changedFiles.includes('helper.py'));
  await writeFile(path.join(statTarget, 'helper.py'), '# original helper\n');
  await writeFile(path.join(statTarget, 'new.py'), '# untracked\n');
  assert.deepEqual((await manager.captureDiff(statTarget, { readOnly: true })).untrackedFiles, ['new.py']);
  await rm(path.join(statTarget, 'new.py'));
  const statIndex = await readFile(path.join(statTarget, '.git', 'index'));
  const statObserved = await manager.captureDiff(statTarget, { readOnly: true });
  assert.equal(statObserved.digest, statFrozen.digest); assert.equal(statObserved.diff, statFrozen.diff);
  assert.deepEqual(statObserved.changedFiles, statFrozen.changedFiles); assert.deepEqual(statObserved.untrackedFiles, []);
  assert.deepEqual(await readFile(path.join(statTarget, '.git', 'index')), statIndex);
  // NUL numstat retains binary and zero-line entries and rename destinations.
  await execFileAsync('git', ['mv', 'space name.py', 'renamed space.py'], { cwd: statTarget });
  await writeFile(path.join(statTarget, 'binary.dat'), Buffer.from([0, 4, 5, 6]));
  await writeFile(path.join(statTarget, 'empty.py'), '');
  // POSIX staging reads the real executable bit; keep the intended mode-only
  // change present in both the worktree and index before the ordinary capture.
  if (process.platform !== 'win32') await chmod(path.join(statTarget, 'helper.py'), 0o755);
  await execFileAsync('git', ['update-index', '--chmod=+x', 'helper.py'], { cwd: statTarget });
  const unusualDefault = await manager.captureDiff(statTarget);
  const unusualIndex = await readFile(path.join(statTarget, '.git', 'index'));
  const unusualReadOnly = await manager.captureDiff(statTarget, { readOnly: true });
  assert.deepEqual(unusualReadOnly.changedFiles, unusualDefault.changedFiles);
  assert.ok(unusualReadOnly.changedFiles.includes('binary.dat'));
  assert.ok(unusualReadOnly.changedFiles.includes('empty.py'));
  assert.ok(unusualReadOnly.changedFiles.includes('helper.py'), 'mode-only change has zero numstat lines but must remain bound');
  assert.match(unusualReadOnly.diff, /old mode 100644\nnew mode 100755/, 'the fixture must retain the actual executable-mode change');
  assert.ok(unusualReadOnly.changedFiles.includes('renamed space.py'));
  assert.equal(unusualReadOnly.diff, unusualDefault.diff); assert.equal(unusualReadOnly.digest, unusualDefault.digest);
  assert.deepEqual(await readFile(path.join(statTarget, '.git', 'index')), unusualIndex);
  console.log('[workspace] read-only actual changedFiles preserve restored dependencies, binary/empty sources and rename destinations without index refresh');

  const snapshotTarget = path.join(root, 'managed', 'MIS_SNAPSHOT', 'workspace');
  const snapshot = await manager.ensure({ missionId: 'MIS_SNAPSHOT', target: snapshotTarget, repository: 'demo', template });
  assert.equal(snapshot.ready, true, JSON.stringify(snapshot));
  assert.equal(await realpath(snapshot.gitRoot), await realpath(snapshotTarget));
  assert.equal(snapshot.dirty, false);
  const snapshotMetadata = JSON.parse(await readFile(path.join(path.dirname(snapshotTarget), 'workspace.json'), 'utf8'));
  assert.equal(snapshotMetadata.mode, 'managed-snapshot');
  await writeFile(path.join(snapshotTarget, 'kernel.cu'), '// candidate change\n', 'utf8');
  await writeFile(path.join(snapshotTarget, 'new-kernel.cu'), '// new candidate file\n', 'utf8');
  await mkdir(path.join(snapshotTarget, '__pycache__'), { recursive: true });
  await writeFile(path.join(snapshotTarget, '__pycache__', 'run.cpython-312.pyc'), 'generated bytecode\n', 'utf8');
  const snapshotDiff = await manager.captureDiff(snapshotTarget);
  assert.equal(snapshotDiff.dirty, true);
  assert.deepEqual(snapshotDiff.changedFiles.toSorted(), ['kernel.cu', 'new-kernel.cu']);
  assert.match(snapshotDiff.digest, /^sha256:[a-f0-9]{64}$/);
  assert.match(snapshotDiff.diff, /candidate change/);
  assert.match(snapshotDiff.diff, /new candidate file/);
  assert.doesNotMatch(snapshotDiff.diff, /run\.cpython-312\.pyc/);


  // The new recovery adapter replaces cumulative nonempty diffs. No accepted
  // repository or HEAD commit is changed and no external process is invoked.
  const referenceA = snapshotDiff;
  await writeFile(path.join(snapshotTarget, 'kernel.cu'), '// second candidate\n');
  await rm(path.join(snapshotTarget, 'new-kernel.cu'));
  await writeFile(path.join(snapshotTarget, 'second-kernel.cu'), '// second-only file\n');
  const referenceB = await manager.captureDiff(snapshotTarget);
  const headBeforeReference = (await manager.captureDiff(snapshotTarget, { readOnly: true })).head;
  await manager.replaceWorkspaceDiff({ repository: snapshotTarget,
    currentDiff: await manager.captureDiff(snapshotTarget, { readOnly: true }), targetDiff: referenceA });
  assert.equal(await readFile(path.join(snapshotTarget, 'kernel.cu'), 'utf8'), '// candidate change\n');
  assert.equal(await readFile(path.join(snapshotTarget, 'new-kernel.cu'), 'utf8'), '// new candidate file\n');
  await assert.rejects(readFile(path.join(snapshotTarget, 'second-kernel.cu')));
  await manager.replaceWorkspaceDiff({ repository: snapshotTarget,
    currentDiff: await manager.captureDiff(snapshotTarget, { readOnly: true }), targetDiff: referenceB });
  assert.equal(await readFile(path.join(snapshotTarget, 'kernel.cu'), 'utf8'), '// second candidate\n');
  await assert.rejects(readFile(path.join(snapshotTarget, 'new-kernel.cu')));
  const stableB = await manager.captureDiff(snapshotTarget, { readOnly: true });
  assert.equal(stableB.head, headBeforeReference);
  assert.equal((await manager.replaceWorkspaceDiff({ repository: snapshotTarget, currentDiff: stableB, targetDiff: referenceB })).changed, false);
  await writeFile(path.join(snapshotTarget, 'kernel.cu'), '// foreign edit\n');
  await assert.rejects(manager.replaceWorkspaceDiff({ repository: snapshotTarget, currentDiff: stableB, targetDiff: referenceA }),
    error => error.code === 'REFERENCE_WORKSPACE_DIFF_INVALID');
  assert.equal(await readFile(path.join(snapshotTarget, 'kernel.cu'), 'utf8'), '// foreign edit\n');
  await writeFile(path.join(snapshotTarget, 'kernel.cu'), '// second candidate\n');
  await writeFile(path.join(snapshotTarget, 'unknown.py'), '# untracked\n');
  await assert.rejects(manager.replaceWorkspaceDiff({ repository: snapshotTarget,
    currentDiff: await manager.captureDiff(snapshotTarget, { readOnly: true }), targetDiff: referenceA }),
    error => error.code === 'REFERENCE_WORKSPACE_DIFF_INVALID');
  await rm(path.join(snapshotTarget, 'unknown.py'));
  const malicious = { ...referenceA, changedFiles: ['../outside.py'] };
  await assert.rejects(manager.replaceWorkspaceDiff({ repository: snapshotTarget,
    currentDiff: await manager.captureDiff(snapshotTarget, { readOnly: true }), targetDiff: malicious }),
    error => error.code === 'REFERENCE_WORKSPACE_DIFF_INVALID');
  assert.equal((await manager.captureDiff(snapshotTarget)).digest, referenceB.digest);

  // Real immutable bundle plus real Git effect. All fixture measurements remain
  // CPU test inputs; this verifies complete bytes, not hardware performance.
  const { createPendingCandidateStore } = await import('../client-runtime/pending-candidate-store.mjs');
  const { createSemanticSnapshot, freezeSemanticSnapshot } = await import('../client-runtime/semantic-snapshot.mjs');
  const { normalizeMissionTestMatrix } = await import('../client-runtime/test-spec.mjs');
  const { ensureRoundBudgetStarted } = await import('../client-runtime/round-budget-contract.mjs');
  const oracle = 'def run(inputs): return inputs\n';
  await writeFile(path.join(snapshotTarget, 'oracle.py'), oracle);
  await writeFile(path.join(snapshotTarget, 'run.py'), oracle + '# retained reference\n');
  const frozenMission = { id: 'MIS_SNAPSHOT', projectId: 'PRJ_SNAPSHOT', operator: 'identity',
    goal: 'reduce latency', title: 'portable reference restore', hardware: ['CPU'], metric: 'latency p50',
    implementation: { id: 'pytorch-python' }, baseline: { oracleRunPy: oracle },
    sourceFiles: ['run.py', 'oracle.py', 'kernel.cu', 'second-kernel.cu'],
    testMatrix: normalizeMissionTestMatrix({ environments: ['CPU'], correctnessCases: 4, warmup: 3, repeats: 10 }) };
  frozenMission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission: frozenMission,
    semanticDraft: { operator: 'identity', inputs: [{ name: 'x', dtype: 'float32', shape: [1] }],
      outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
  const frozenState = { activeMissionId: frozenMission.id, baseline: { oracleRunPy: oracle },
    testMatrix: frozenMission.testMatrix, iterationStats: {}, missionBudgetMs: 2400000 };
  ensureRoundBudgetStarted(frozenState);
  const store = createPendingCandidateStore({ artifactDirForMission: () => path.join(root, 'reference-artifacts') });
  const frozenDiff = await manager.captureDiff(snapshotTarget);
  const frozen = await store.freeze({ state: frozenState, mission: frozenMission,
    candidate: { id: 'reference-candidate', sourceRunId: 'generation-reference', patchDigest: frozenDiff.digest, files: 'run.py' },
    workspace: snapshotTarget, diff: frozenDiff });
  await writeFile(path.join(snapshotTarget, 'run.py'), oracle + '# later candidate\n');
  await manager.captureDiff(snapshotTarget);
  const bundle = await store.read(frozen);
  await manager.replaceWorkspaceDiff({ repository: snapshotTarget,
    currentDiff: await manager.captureDiff(snapshotTarget, { readOnly: true }), targetDiff: bundle.manifest.diff });
  const verification = await store.verifyWorkspace(frozen, { workspace: snapshotTarget,
    diff: await manager.captureDiff(snapshotTarget, { readOnly: true }) });
  assert.equal(verification.patchDigest, frozenDiff.digest);
  assert.deepEqual(verification.files, bundle.manifest.files);
  assert.equal(await readFile(path.join(snapshotTarget, 'run.py'), 'utf8'), oracle + '# retained reference\n');
  assert.equal((await manager.captureDiff(snapshotTarget, { readOnly: true })).head, headBeforeReference);
  console.log('[workspace] nonempty reference replacement and immutable complete-source verification passed');


  await writeFile(path.join(snapshotTarget, 'readonly-new.py'), '# untracked source observation\n');
  const indexBeforeReadOnly = await readFile(path.join(snapshotTarget, '.git', 'index'));
  const readOnlySource = await manager.captureCandidateSource({ workspace: snapshotTarget, requiredFiles: ['readonly-new.py'], readOnly: true });
  assert.equal(readOnlySource.sourceFiles['readonly-new.py'], '# untracked source observation\n');
  assert.equal(readOnlySource.manifest.dirty, true, 'real tracked source changes retain a nonempty read-only Diff');
  assert.ok(readOnlySource.manifest.diff.length > 0);
  assert.deepEqual(await readFile(path.join(snapshotTarget, '.git', 'index')), indexBeforeReadOnly);
  await rm(path.join(snapshotTarget, 'readonly-new.py'));
  const textconvMarker = path.join(root, 'textconv-executed'), textconvScript = path.join(root, 'textconv.cjs');
  await writeFile(textconvScript, `require('node:fs').writeFileSync(${JSON.stringify(textconvMarker)}, 'executed'); process.stdout.write('converted');`);
  const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const textconvCommand = shellQuote(process.execPath.replaceAll('\\', '/')) + ' ' + shellQuote(textconvScript.replaceAll('\\', '/'));
  await execFileAsync('git', ['config', 'diff.readonlyprobe.textconv', textconvCommand], { cwd: snapshotTarget });
  const attributes = path.join(snapshotTarget, '.git', 'info', 'attributes');
  await writeFile(attributes, 'run.py diff=readonlyprobe\n');
  const textconvIndex = await readFile(path.join(snapshotTarget, '.git', 'index'));
  await manager.captureCandidateSource({ workspace: snapshotTarget, requiredFiles: ['run.py'], readOnly: true });
  await assert.rejects(readFile(textconvMarker), { code: 'ENOENT' });
  assert.deepEqual(await readFile(path.join(snapshotTarget, '.git', 'index')), textconvIndex);
  await execFileAsync('git', ['diff', '--textconv', 'HEAD', '--', 'run.py'], { cwd: snapshotTarget });
  assert.equal(await readFile(textconvMarker, 'utf8'), 'executed', 'the configured converter is live in the positive control');
  await rm(textconvMarker); await rm(attributes);
  await execFileAsync('git', ['config', '--unset', 'diff.readonlyprobe.textconv'], { cwd: snapshotTarget });

  const sourceObservation = await manager.captureCandidateSource({ workspace: snapshotTarget, requiredFiles: ['oracle.py', 'run.py'] });
  assert.equal(sourceObservation.manifest.digest, frozenDiff.digest);
  assert.equal(sourceObservation.sourceFiles['run.py'], oracle + '# retained reference\n');
  assert.equal(sourceObservation.sourceFiles['kernel.cu'], '// second candidate\n');
  await assert.rejects(manager.captureCandidateSource({ workspace: snapshotTarget, requiredFiles: ['../outside.py'] }),
    error => error.code === 'AGENT_TOOL_SOURCE_SCOPE');
  await assert.rejects(manager.captureCandidateSource({ workspace: snapshotTarget, requiredFiles: Array.from({ length: 33 }, (_, i) => 'required-' + i + '.py') }),
    error => error.code === 'AGENT_TOOL_SOURCE_LIMIT');
  await writeFile(path.join(snapshotTarget, 'bad-utf8.py'), Buffer.from([0xff, 0xfe]));
  await assert.rejects(manager.captureCandidateSource({ workspace: snapshotTarget, requiredFiles: ['run.py'] }),
    error => error.code === 'AGENT_TOOL_SOURCE_ENCODING');
  await rm(path.join(snapshotTarget, 'bad-utf8.py'));
  await writeFile(path.join(snapshotTarget, 'too-large.py'), Buffer.alloc(1024 * 1024 + 1, 65));
  await assert.rejects(manager.captureCandidateSource({ workspace: snapshotTarget, requiredFiles: ['run.py'] }),
    error => error.code === 'AGENT_TOOL_SOURCE_LIMIT');
  await rm(path.join(snapshotTarget, 'too-large.py'));

  let changedDuringCapture = false;
  const driftManager = createWorkspaceManager({ execFileImpl: (command, args, options, callback) =>
    execFile(command, args, options, (error, stdout, stderr) => {
      if (!changedDuringCapture && args[0] === 'diff' && args.includes('--binary')) {
        changedDuringCapture = true;
        writeFile(path.join(snapshotTarget, 'run.py'), oracle + '# changed during observation\n')
          .then(() => callback(error, stdout, stderr), callback);
      } else callback(error, stdout, stderr);
    }) });
  await assert.rejects(driftManager.captureCandidateSource({ workspace: snapshotTarget, requiredFiles: ['run.py'] }),
    error => error.code === 'AGENT_TOOL_SOURCE_CHANGED');
  assert.equal(changedDuringCapture, true);
  await writeFile(path.join(snapshotTarget, 'run.py'), oracle + '# retained reference\n');

  console.log('[workspace] shared bounded source capture preserves exact UTF-8 and rejects escaping, oversized and invalid source');

  const repository = path.join(root, 'source-repository');
  await mkdir(repository, { recursive: true });
  await execFileAsync('git', ['init'], { cwd: repository });
  await execFileAsync('git', ['config', 'user.name', 'Workspace Test'], { cwd: repository });
  await execFileAsync('git', ['config', 'user.email', 'workspace-test@local.invalid'], { cwd: repository });
  await writeFile(path.join(repository, 'operator.py'), '# source\n', 'utf8');
  await execFileAsync('git', ['add', '-A'], { cwd: repository });
  await execFileAsync('git', ['commit', '-m', 'source baseline'], { cwd: repository });
  await manager.excludeProjectRuntime(repository);

  const projectLocalTarget = path.join(repository, '.operator-studio', 'workspaces', 'MIS_LOCAL', 'workspace');
  const projectLocal = await manager.ensure({ missionId: 'MIS_LOCAL', target: projectLocalTarget, repository, template, mode: 'snapshot' });
  assert.equal(projectLocal.ready, true, JSON.stringify(projectLocal));
  assert.equal(await realpath(projectLocal.gitRoot), await realpath(projectLocalTarget));
  const localMetadata = JSON.parse(await readFile(path.join(path.dirname(projectLocalTarget), 'workspace.json'), 'utf8'));
  assert.equal(localMetadata.mode, 'managed-snapshot');
  assert.equal((await readFile(path.join(projectLocalTarget, 'operator.py'), 'utf8')).trim(), '# source');
  await assert.rejects(readFile(path.join(projectLocalTarget, '.operator-studio', 'workspaces', 'MIS_LOCAL', 'workspace', 'operator.py'), 'utf8'));
	  assert.equal((await execFileAsync('git', ['status', '--porcelain'], { cwd: repository })).stdout.trim(), '');

	  const remoteRepository = path.join(root, 'remote-repository');
	  await mkdir(remoteRepository, { recursive: true });
	  await execFileAsync('git', ['init'], { cwd: remoteRepository });
	  await execFileAsync('git', ['config', 'user.name', 'Workspace Test'], { cwd: remoteRepository });
	  await execFileAsync('git', ['config', 'user.email', 'workspace-test@local.invalid'], { cwd: remoteRepository });
	  await writeFile(path.join(remoteRepository, 'README.md'), '# remote baseline\n', 'utf8');
	  await execFileAsync('git', ['add', '-A'], { cwd: remoteRepository });
	  await execFileAsync('git', ['commit', '-m', 'remote baseline'], { cwd: remoteRepository });

	  const clonedRepository = path.join(root, 'cloned-repository');
	  const clonedBootstrap = await manager.bootstrapRepository({ target: clonedRepository, source: remoteRepository, ref: 'HEAD' });
	  assert.equal(clonedBootstrap.trackedFiles, 1);
	  assert.equal((await readFile(path.join(clonedRepository, 'README.md'), 'utf8')).trim(), '# remote baseline');

	  const emptyRepository = path.join(root, 'empty-repository');
	  await mkdir(emptyRepository, { recursive: true });
	  await execFileAsync('git', ['init'], { cwd: emptyRepository });
	  await execFileAsync('git', ['config', 'user.name', 'Workspace Test'], { cwd: emptyRepository });
	  await execFileAsync('git', ['config', 'user.email', 'workspace-test@local.invalid'], { cwd: emptyRepository });
	  await execFileAsync('git', ['commit', '--allow-empty', '-m', 'empty baseline'], { cwd: emptyRepository });
	  assert.equal((await manager.inspect(emptyRepository, { refresh: true })).baselineEmpty, true);
	  const fetchedBootstrap = await manager.bootstrapRepository({ target: emptyRepository, source: remoteRepository, ref: 'HEAD' });
	  assert.equal(fetchedBootstrap.trackedFiles, 1);
	  assert.equal((await readFile(path.join(emptyRepository, 'README.md'), 'utf8')).trim(), '# remote baseline');

	  console.log('[workspace] managed snapshot, authoritative diff, and project-local isolation contracts passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
