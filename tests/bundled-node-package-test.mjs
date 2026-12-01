import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdtemp, mkdir, chmod, readdir, rm, symlink, lstat } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = '24.19.0';
const archiveName = `node-v${version}-linux-x64.tar.xz`;
const expectedSha256 = '14b342e71204f811bde6153be8e04b62aef63c236fef92b55f9c83154b409647';
const archive = await readFile(path.join(root, 'vendor', 'node', archiveName));
const dependencyArchive = await readFile(path.join(root, 'vendor', 'node', 'node-modules-linux-x64.tar.gz'));
const dependencyArchivePath = path.join(root, 'vendor', 'node', 'node-modules-linux-x64.tar.gz');
const officialSums = await readFile(path.join(root, 'vendor', 'node', 'SHASUMS256.txt'), 'utf8');
const installer = await readFile(path.join(root, 'scripts', 'install-bundled-node.sh'), 'utf8');
const wrapper = await readFile(path.join(root, 'scripts', 'with-bundled-node.sh'), 'utf8');
const launcher = await readFile(path.join(root, 'tools', 'local-c500-tester', 'launcher.cjs'), 'utf8');

assert.ok(archive.length > 30_000_000, 'bundled Node archive is unexpectedly small');
assert.equal(archive.subarray(0, 6).toString('hex'), 'fd377a585a00', 'archive must have an XZ header');
assert.equal(createHash('sha256').update(archive).digest('hex'), expectedSha256);
assert.ok(dependencyArchive.length > 10_000_000, 'bundled Linux dependencies are unexpectedly small');
assert.equal(createHash('sha256').update(dependencyArchive).digest('hex'), '04ebed39d8752ffb614e0659360037f0455a1704bfe208d4617d99709a380e3d');
// An absolute Windows path carries a drive-letter colon, which GNU tar reads as `host:path`
// ("Cannot connect to F: resolve failed"). Use the file name with an explicit cwd instead.
const archiveListing = spawnSync('tar', ['-tzf', path.basename(dependencyArchivePath)], { cwd: path.dirname(dependencyArchivePath), encoding: 'utf8', windowsHide: true });
assert.equal(archiveListing.status, 0, archiveListing.stderr || 'unable to inspect bundled dependencies');
for (const required of ['node_modules/ink/package.json', 'node_modules/react/package.json', 'node_modules/yoga-layout/package.json', 'node_modules/@esbuild/linux-x64/bin/esbuild']) {
  assert.match(archiveListing.stdout, new RegExp(`^${required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\r?$`, 'm'));
}
assert.match(officialSums, new RegExp(`^${expectedSha256}  ${archiveName.replaceAll('.', '\\.')}\\r?$`, 'm'));
assert.match(installer, /NODE_VERSION='24\.19\.0'/);
assert.match(installer, new RegExp(`EXPECTED_SHA256='${expectedSha256}'`));
assert.match(installer, /uname -m/);
assert.match(installer, /sha256sum/);
assert.match(installer, /bin\/node.*npm-cli\.js/);
assert.match(wrapper, /install-bundled-node\.sh.*--print-install-dir/);
assert.match(wrapper, /exec "\$@"/);
assert.doesNotMatch(launcher, /\?\.|\?\?/);
assert.doesNotMatch(launcher, /require\(['"]node:/);
assert.match(launcher, /currentMajor >= 20/);
assert.match(launcher, /bundled Node v/);
assert.match(launcher, /node-modules-linux-x64\.tar\.gz/);
assert.match(launcher, /installing locked dependencies|extracting bundled Linux dependencies/);
assert.match(launcher, /OPERATOR_RUNTIME_MODE:\s*simulationRequested \? 'reference-fixture' : \(inheritedEnvironment\.OPERATOR_RUNTIME_MODE \|\| 'claude-code'\)/);
assert.match(launcher, /OPERATOR_LOCAL_C500_MOCK:\s*'0'/);
assert.match(launcher, /delete launchEnvironment\.LOCAL_C500_API_URL/);
assert.match(launcher, /delete launchEnvironment\.OPERATOR_LOCAL_C500_COMMAND/);
assert.match(launcher, /delete launchEnvironment\.OPERATOR_MUXI_DEVICE/);
assert.doesNotMatch(launcher, /process\.env\.OPERATOR_BUNDLED_NODE_HOME/);

process.stdout.write('[bundled-node-package] official archive, checksum, installer, and wrapper passed\n');


// Tool ports below simulate Linux architectures; shell fixtures are not native Node.
const temporaryRoot = realpathSync.native(os.tmpdir());
const testRoot = await mkdtemp(path.join(temporaryRoot, 'operator-node-bootstrap '));
const bash = process.env.OPERATOR_TEST_BASH || 'bash';
const shellPath = f => process.platform === 'win32' ? '/' + f[0].toLowerCase() + f.slice(2).replaceAll('\\', '/') : f;
const armSha = '6ad1325edbdb5649c379b75a237147a666c95d4f9ae8d340fef2d1575d289ad2';
const header = machine => '7f 45 4c 46 02 01 01 00 00 00 00 00 00 00 00 00 02 00 ' + machine;
let checks = 0;
async function fixture(name, o = {}) {
  const project = path.join(testRoot, name + ' 中文 project'), tools = path.join(project, 'tools'), home = path.join(project, o.relativeHome || 'node home');
  const arch = o.arch || 'aarch64', arm = ['aarch64', 'arm64'].includes(arch);
  const version = arm ? '24.21.0' : '24.19.0', platform = arm ? 'linux-arm64' : 'linux-x64';
  const install = path.join(home, `node-v${version}-${platform}`), log = path.join(project, 'executed.log'), fakeNode = path.join(project, 'node-fixture');
  for (const d of ['scripts', 'vendor/node', 'tools']) await mkdir(path.join(project, d), { recursive: true });
  await writeFile(path.join(project, 'scripts/install-bundled-node.sh'), installer);
  await writeFile(path.join(project, 'scripts/with-bundled-node.sh'), wrapper);
  const executable = async (f, text) => { await writeFile(f, text); await chmod(f, 0o755); };
  await executable(fakeNode, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$OPERATOR_TEST_EXEC_LOG"\ncase "$1" in --version) printf "v%s\\n" "$OPERATOR_TEST_VERSION";; *) printf "11.fixture\\n";; esac\n');
  const ports = {
    uname: '#!/bin/sh\ncase "$1" in -s) printf "%s\\n" "$OPERATOR_TEST_OS";; -m) printf "%s\\n" "$OPERATOR_TEST_ARCH";; esac\n',
    sha256sum: '#!/bin/sh\nprintf "%s  %s\\n" "$OPERATOR_TEST_SHA" "$1"\n',
    od: '#!/bin/sh\nprintf "%s\\n" "$OPERATOR_TEST_ELF"\n',
    tar: '#!/bin/sh\n[ "$OPERATOR_TEST_TAR_EXIT" = 0 ] || exit "$OPERATOR_TEST_TAR_EXIT"\nmkdir -p "$4/bin" "$4/lib/node_modules/npm/bin"\ncp "$OPERATOR_TEST_NODE" "$4/bin/node"\ncp "$OPERATOR_TEST_NODE" "$4/bin/npm"\ncp "$OPERATOR_TEST_NODE" "$4/bin/npx"\nprintf "// fixture\\n" > "$4/lib/node_modules/npm/bin/npm-cli.js"\n',
  };
  if (o.cleanupFails) ports.rm = '#!/bin/sh\nexit 1\n';
  for (const [name, text] of Object.entries(ports)) await executable(path.join(tools, name), text);
  if (!o.missing) await writeFile(path.join(project, 'vendor/node', `node-v${version}-${platform}.tar.xz`), 'archive fixture');
  if (o.existing || o.incomplete) {
    await mkdir(install, { recursive: true }); await writeFile(path.join(install, 'keep.txt'), 'existing bytes');
    if (o.existing) {
      await mkdir(path.join(install, 'bin')); await mkdir(path.join(install, 'lib/node_modules/npm/bin'), { recursive: true });
      for (const command of ['node', 'npm', 'npx']) await executable(path.join(install, 'bin', command), await readFile(fakeNode, 'utf8'));
      await writeFile(path.join(install, 'lib/node_modules/npm/bin/npm-cli.js'), '// fixture');
    }
  }
  const env = { ...process.env, OPERATOR_BUNDLED_NODE_HOME: o.relativeHome || shellPath(home), OPERATOR_TEST_TOOLS: shellPath(tools),
    OPERATOR_TEST_OS: o.os || 'Linux', OPERATOR_TEST_ARCH: arch, OPERATOR_TEST_SHA: o.sha || (arm ? armSha : expectedSha256),
    OPERATOR_TEST_ELF: o.elf || header(arm ? 'b7 00' : '3e 00'), OPERATOR_TEST_VERSION: o.version || version,
    OPERATOR_TEST_NODE: shellPath(fakeNode), OPERATOR_TEST_EXEC_LOG: shellPath(log), OPERATOR_TEST_TAR_EXIT: String(o.tarExit || 0) };
  const run = (script = 'install-bundled-node.sh', args = [], cwd = project) => {
    const result = spawnSync(bash, ['--noprofile', '--norc', '-c', 'export PATH="$OPERATOR_TEST_TOOLS:$PATH"; exec bash "$@"',
      'bootstrap-fixture', shellPath(path.join(project, 'scripts', script)), ...args],
      { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 256 * 1024 });
    if (result.error) throw result.error; return result;
  };
  const executed = () => readFile(log, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
  return { project, home, install, run, executed, env, fakeNode };
}
try {
  const missing = await fixture('missing', { missing: true }), absent = missing.run();
  assert.notEqual(absent.status, 0); assert.match(absent.stderr, /缺少 linux-arm64 离线包/);
  assert.ok(absent.stderr.includes('https://nodejs.org/dist/v24.21.0/node-v24.21.0-linux-arm64.tar.xz'));
  assert.ok(absent.stderr.includes(armSha)); assert.equal(await missing.executed(), ''); checks++;
  for (const o of [
    { name: 'sha', sha: '0'.repeat(64), error: /校验不符/ },
    { name: 'os', os: 'Darwin', error: /需要 Linux/ },
    { name: 'arch', arch: 's390x', error: /没有已登记/ },
    { name: 'arm-wrong', existing: true, elf: header('3e 00'), error: /架构不匹配/ },
    { name: 'x64-wrong', arch: 'x86_64', existing: true, elf: header('b7 00'), error: /架构不匹配/ },
    { name: 'non-elf', existing: true, elf: '00 00', error: /不是已登记/ },
  ]) {
    const f = await fixture(o.name, o), result = f.run();
    assert.notEqual(result.status, 0); assert.match(result.stderr, o.error); assert.equal(await f.executed(), ''); checks++;
  }
  for (const arch of ['aarch64', 'arm64', 'x86_64', 'amd64']) {
    const f = await fixture('success-' + arch, { arch }), result = f.run('install-bundled-node.sh', ['--print-install-dir']);
    assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout.trim(), shellPath(f.install));
    assert.ok((await f.executed()).includes('--version')); checks++;
  }
  const incomplete = await fixture('incomplete', { incomplete: true }), incompleteResult = incomplete.run();
  assert.notEqual(incompleteResult.status, 0); assert.match(incompleteResult.stderr, /现有安装不完整，已保留/);
  assert.equal(await readFile(path.join(incomplete.install, 'keep.txt'), 'utf8'), 'existing bytes'); assert.equal(await incomplete.executed(), ''); checks++;
  const badVersion = await fixture('version', { version: '0.0.0' }), versionResult = badVersion.run();
  assert.notEqual(versionResult.status, 0); assert.match(versionResult.stderr, /版本不符合锁定/); checks++;
  const wrapped = await fixture('wrapped', { existing: true }), forwarded = wrapped.run('with-bundled-node.sh', ['node', '--version']);
  assert.equal(forwarded.status, 0, forwarded.stderr); assert.equal(forwarded.stdout.trim(), 'v24.21.0'); checks++;
  const wrongWrapped = await fixture('wrong-wrapped', { existing: true, elf: header('3e 00') }), stopped = wrongWrapped.run('with-bundled-node.sh', ['node', '--version']);
  assert.notEqual(stopped.status, 0); assert.match(stopped.stderr, /架构不匹配/); assert.equal(await wrongWrapped.executed(), ''); checks++;
  const retained = await fixture('cleanup', { tarExit: 23, cleanupFails: true }), failedExtract = retained.run();
  assert.equal(failedExtract.status, 23); assert.match(failedExtract.stderr, /清理失败，已保留/);
  assert.ok((await readdir(retained.home)).some(name => name.startsWith('.node-install.'))); checks++;


  // Missing local npm/npx must refuse before wrapper PATH can reach a fallback.
  for (const command of ['npm', 'npx']) {
    const f = await fixture('missing-' + command, { existing: true });
    await rm(path.join(f.install, 'bin', command));
    const marker = path.join(f.project, 'fallback.marker');
    await writeFile(path.join(f.project, 'tools', command), '#!/bin/sh\nprintf fallback > "$OPERATOR_TEST_FALLBACK_MARKER"\n');
    await chmod(path.join(f.project, 'tools', command), 0o755);
    f.env.OPERATOR_TEST_FALLBACK_MARKER = shellPath(marker);
    const result = f.run('with-bundled-node.sh', [command, '--version']);
    assert.notEqual(result.status, 0); assert.match(result.stderr, /缺少必需 npm\/npx 入口/);
    assert.ok(result.stderr.includes('/bin/' + command), result.stderr);
    await assert.rejects(lstat(marker), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(f.install, 'keep.txt'), 'utf8'), 'existing bytes'); checks++;
  }

  // Real filesystem boundaries and sentinels; realpath is never injected.
  const foreignCwd = path.join(testRoot, 'foreign cwd');
  await mkdir(foreignCwd);
  const relativeHome = 'relative node/home';
  const relativeFixture = await fixture('relative-home', { relativeHome });
  const relativeResult = relativeFixture.run('install-bundled-node.sh', ['--print-install-dir'], foreignCwd);
  assert.equal(relativeResult.status, 0, relativeResult.stderr);
  assert.equal(relativeResult.stdout.trim(), shellPath(relativeFixture.install));
  await assert.rejects(lstat(path.join(foreignCwd, relativeHome)), { code: 'ENOENT' }); checks++;

  const external = async name => {
    const dir = path.join(testRoot, 'outside-' + name);
    await mkdir(dir);
    await writeFile(path.join(dir, 'canary.txt'), 'do not change');
    return dir;
  };
  const unchanged = async dir => {
    assert.deepEqual(await readdir(dir), ['canary.txt']);
    assert.equal(await readFile(path.join(dir, 'canary.txt'), 'utf8'), 'do not change');
  };
  const outsideHome = await external('absolute'), absoluteFixture = await fixture('absolute-home');
  absoluteFixture.env.OPERATOR_BUNDLED_NODE_HOME = shellPath(outsideHome);
  const absoluteResult = absoluteFixture.run();
  assert.notEqual(absoluteResult.status, 0); assert.match(absoluteResult.stderr, /安装路径越界/);
  assert.equal(await absoluteFixture.executed(), ''); await unchanged(outsideHome); checks++;

  const parentOutside = await external('parent'), parentFixture = await fixture('parent-link');
  await symlink(parentOutside, path.join(parentFixture.project, 'linked-home'), process.platform === 'win32' ? 'junction' : 'dir');
  parentFixture.env.OPERATOR_BUNDLED_NODE_HOME = 'linked-home/new-install';
  const parentResult = parentFixture.run();
  assert.notEqual(parentResult.status, 0); assert.match(parentResult.stderr, /安装路径越界/);
  assert.equal(await parentFixture.executed(), ''); await unchanged(parentOutside); checks++;

  const binOutside = await external('bin'), binFixture = await fixture('bin-link', { incomplete: true });
  await writeFile(path.join(binOutside, 'node'), await readFile(binFixture.fakeNode));
  await chmod(path.join(binOutside, 'node'), 0o755);
  await symlink(binOutside, path.join(binFixture.install, 'bin'), process.platform === 'win32' ? 'junction' : 'dir');
  const binBefore = await readFile(path.join(binOutside, 'node'));
  const binResult = binFixture.run();
  assert.notEqual(binResult.status, 0); assert.match(binResult.stderr, /符号链接|安装路径越界/);
  assert.equal(await binFixture.executed(), '');
  assert.deepEqual(await readFile(path.join(binOutside, 'node')), binBefore);
  assert.deepEqual((await readdir(binOutside)).sort(), ['canary.txt', 'node']); checks++;

  // Windows junctions cover directory escapes. Literal file symlinks additionally
  // run where the host grants that operation; native Linux verifier requires it.
  const nodeFixture = await fixture('node-link', { incomplete: true }), nodeOutside = await external('node');
  await mkdir(path.join(nodeFixture.install, 'bin'));
  await writeFile(path.join(nodeOutside, 'node'), await readFile(nodeFixture.fakeNode));
  await chmod(path.join(nodeOutside, 'node'), 0o755);
  try {
    await symlink(path.join(nodeOutside, 'node'), path.join(nodeFixture.install, 'bin/node'), 'file');
  } catch (e) {
    if (process.platform !== 'win32' || e.code !== 'EPERM') throw e;
    process.stdout.write('[bundled-node-package] literal file symlink unavailable on Windows; required by native verifier\n');
  }
  if (await lstat(path.join(nodeFixture.install, 'bin/node')).catch(e => { if (e.code === 'ENOENT') return null; throw e; })) {
    const nodeBefore = await readFile(path.join(nodeOutside, 'node')), nodeResult = nodeFixture.run();
    assert.notEqual(nodeResult.status, 0); assert.match(nodeResult.stderr, /符号链接|安装路径越界/);
    assert.equal(await nodeFixture.executed(), '');
    assert.deepEqual(await readFile(path.join(nodeOutside, 'node')), nodeBefore);
    assert.deepEqual((await readdir(nodeOutside)).sort(), ['canary.txt', 'node']); checks++;
  }

} finally {
  const relative = path.relative(temporaryRoot, path.resolve(testRoot));
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
  await rm(testRoot, { recursive: true, force: true }).catch(e => console.warn('[bundled-node-package] retained fixture directory ' + testRoot + ': ' + e.message));
}
process.stdout.write(`[bundled-node-package] ${checks} Bash bootstrap cases passed (architecture simulated, filesystem boundaries real); no Linux Node binary executed\n`);
