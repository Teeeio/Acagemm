import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Package the current reviewed working tree, never a recursive repository copy.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  if (index < 0 || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing ${name}`);
  return args[index + 1];
};
if (args.length !== 4 || !args.includes('--output') || !args.includes('--license-dir')) {
  throw new Error('Usage: node scripts/package-windows-trial.mjs --output release/<new-directory> --license-dir <prepared-licenses>');
}
if (process.platform !== 'win32' || process.arch !== 'x64' || Number(process.versions.node.split('.')[0]) < 20) {
  throw new Error('Build on Windows x64 with Node 20+; the running Node executable is included.');
}
const output = path.resolve(root, option('--output'));
const licenseDir = path.resolve(root, option('--license-dir'));
const releaseRoot = path.join(root, 'release');
const inside = (base, candidate) => {
  const relative = path.relative(base, candidate);
  return relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
};
if (!inside(releaseRoot, output)) throw new Error('Output must be a new directory below repository release/.');
await mkdir(releaseRoot, { recursive: true });
if (await realpath(releaseRoot) !== path.join(await realpath(root), 'release')) throw new Error('release/ must not redirect outside the repository.');
if (path.dirname(output) !== releaseRoot) throw new Error('Output must be directly below release/.');
const digest = (buffer) => createHash('sha256').update(buffer).digest('hex');
const posix = (value) => value.split(path.sep).join('/');
const files = [];
const inputs = [];
const write = async (relative, bytes, source = null) => {
  const destination = path.resolve(output, relative);
  if (!inside(output, destination)) throw new Error(`Invalid output path: ${relative}`);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, bytes, { flag: 'wx' });
  files.push({ path: posix(relative), bytes: bytes.length, sha256: digest(bytes) });
  if (source) inputs.push({ source, sha256: digest(bytes) });
};
const copy = async (source, relative) => {
  const stat = await lstat(source);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Not an ordinary input file: ${source}`);
  await write(relative, await readFile(source), source);
};
const sourceExtensions = new Set(['.mjs', '.cjs', '.js', '.yaml', '.yml', '.py', '.ps1', '.md', '.txt', '.cu', '.cuh', '.h', '.hpp', '.cpp', '.cc', '.c']);
const excludedNames = new Set(['.git', '.codex', '.agents', '.dispatch', '__pycache__', 'node_modules', '.env', 'auth.json', 'credentials.json']);
const tree = async (source, relative, dependency = false) => {
  if ((await lstat(source)).isSymbolicLink()) throw new Error(`Linked input directory: ${source}`);
  for (const entry of (await readdir(source, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (excludedNames.has(entry.name) || entry.name.startsWith('.')) continue;
    const absolute = path.join(source, entry.name);
    const target = path.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Linked input: ${absolute}`);
    if (entry.isDirectory()) await tree(absolute, target, dependency);
    else if (entry.isFile() && (dependency || sourceExtensions.has(path.extname(entry.name)))) await copy(absolute, target);
  }
};

// Fail before creating a candidate when required external notices are absent.
const extraLicenses = ['NODE-LICENSE.txt', 'YOGA-LICENSE.txt', 'ANSI-TOKENIZE-LICENSE.txt'];
for (const name of extraLicenses) {
  const text = await readFile(path.join(licenseDir, name), 'utf8');
  if (!text.includes('Permission is hereby granted') || !text.includes('Copyright')) throw new Error(`Incomplete notice: ${name}`);
}
const packageBytes = await readFile(path.join(root, 'package.json'));
const lockBytes = await readFile(path.join(root, 'package-lock.json'));
const pkg = JSON.parse(packageBytes);
const lock = JSON.parse(lockBytes);
const installedPackages = Object.entries(lock.packages).filter(([name, spec]) => name.startsWith('node_modules/') && !spec.dev && !spec.devOptional && !spec.link);
const packages = [];
for (const [name, spec] of installedPackages) {
  if (!inside(path.join(root, 'node_modules'), path.resolve(root, name))) throw new Error(`Invalid package path ${name}`);
  const directory = path.join(root, name);
  if (await realpath(directory) !== directory) throw new Error(`Dependency redirects outside its installed path: ${name}`);
  const metadata = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
  if (metadata.version !== spec.version) throw new Error(`Dependency version differs from lock: ${name}`);
  packages.push({ path: name, name: metadata.name, version: metadata.version, license: metadata.license || null });
}
for (const [name, version] of Object.entries(pkg.dependencies)) {
  if (!packages.some(item => item.path === `node_modules/${name}` && item.version === version)) throw new Error(`Missing locked root dependency: ${name}`);
}
await mkdir(output); // Never replace, delete or repair an existing package.
for (const directory of ['client-runtime', 'tools/local-c500-tester', 'test-fixtures/mla-kernels']) {
  await tree(path.join(root, directory), path.join('app', directory));
}
for (const name of ['local-c500-runner.py', 'local-shared-gpu-runner.py', 'local-cpu-runner.py', 'metax-c500/runner.py', 'metax-c500/reproducibility.py', 'metax-c500/diagnostics.py', 'ascend910b/runner.py']) {
  await copy(path.join(root, 'tools', name), path.join('app', 'tools', name));
}
for (const [name] of installedPackages) await tree(path.join(root, name), path.join('app', name), true);
const packagedPackage = { name: pkg.name, version: pkg.version, private: true, type: 'module', dependencies: pkg.dependencies };
await write('app/package.json', Buffer.from(JSON.stringify(packagedPackage, null, 2) + '\n'));
// The development lock contains a local self-reference; do not distribute it.
const packagedLock = { name: pkg.name, version: pkg.version, lockfileVersion: 3, requires: true,
  packages: { '': { name: pkg.name, version: pkg.version, dependencies: pkg.dependencies }, ...Object.fromEntries(installedPackages) } };
await write('app/package-lock.json', Buffer.from(JSON.stringify(packagedLock, null, 2) + '\n'));
await copy(process.execPath, 'runtime/node.exe');
for (const name of extraLicenses) await copy(path.join(licenseDir, name), path.join('licenses', name));
for (const name of ['trial.mjs', 'start.cmd', '使用说明.txt']) {
  await copy(path.join(root, 'scripts/windows-trial', name), name);
}
const notices = [
  'Acagemm internal Windows development trial. Application sources remain internal.',
  'Node.js ' + process.version + ': licenses/NODE-LICENSE.txt',
  'yoga-layout 3.2.1: licenses/YOGA-LICENSE.txt',
  '@alcalzone/ansi-tokenize 0.1.3: licenses/ANSI-TOKENIZE-LICENSE.txt',
  'Other package notices are preserved inside app/node_modules/<package>.',
  '', ...packages.map(item => `${item.path}: ${item.version}; ${item.license || 'see package notices'}`), '',
  'Additional notice sources:',
  `https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`,
  'https://raw.githubusercontent.com/facebook/yoga/v3.2.1/LICENSE',
  'https://raw.githubusercontent.com/AlCalzone/ansi-tokenize/master/LICENSE (upstream supplemental notice; npm package declares MIT)', '',
].join('\n');
await write('THIRD-PARTY-NOTICES.txt', Buffer.from(notices));
// Reject drift while copying, including uncommitted sources and dependency bytes.
for (const input of inputs) {
  if (digest(await readFile(input.source)) !== input.sha256) throw new Error(`Input changed during packaging: ${input.source}`);
}
if (digest(await readFile(path.join(root, 'package.json'))) !== digest(packageBytes)
    || digest(await readFile(path.join(root, 'package-lock.json'))) !== digest(lockBytes)) throw new Error('Package metadata changed during packaging.');
files.sort((a, b) => a.path.localeCompare(b.path));
const sourceFiles = files.filter(file => file.path.startsWith('app/') && !file.path.startsWith('app/node_modules/'));
const manifest = {
  format: 1, title: 'Acagemm Windows internal development trial', createdAt: new Date().toISOString(),
  platform: 'win32', arch: 'x64', nodeVersion: process.version, applicationVersion: pkg.version,
  scope: 'Single start.cmd entry; saved TUI Agent/execution preferences apply on launch, generate-only by default, qualified local NVIDIA execution after explicit configuration.',
  sourceDigest: digest(Buffer.from(JSON.stringify(sourceFiles))),
  originalPackageSha256: digest(packageBytes), originalLockSha256: digest(lockBytes),
  builderSha256: digest(await readFile(fileURLToPath(import.meta.url))),
  packages, files,
};
await writeFile(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ output, files: files.length, sourceDigest: manifest.sourceDigest, bytes: files.reduce((sum, file) => sum + file.bytes, 0), nodeVersion: process.version }));
