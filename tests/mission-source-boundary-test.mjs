import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { inspectMissionSources, stageMissionSources } from '../tools/local-c500-tester/mission-sources.mjs';
import { sourcePickerRows } from '../tools/local-c500-tester/components/MissionSourcePicker.mjs';

const started = performance.now();
const home = await mkdtemp(path.join(os.tmpdir(), 'mission-source-boundary-'));
const source = path.join(home, 'source'), staging = path.join(home, 'intakes');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const optionsFor = preview => ({ includeIgnoredPaths: preview.sourcePolicy.includeIgnoredPaths,
  expectedReviewDigest: preview.reviewDigest, expectedPolicyDigest: preview.sourcePolicy.digest });
try {
  await mkdir(path.join(source, 'deps'), { recursive: true });
  await mkdir(path.join(source, '.git'));
  await mkdir(path.join(source, '.aws'));
  await mkdir(path.join(source, 'node_modules'));
  await writeFile(path.join(source, 'run.py'), '# Synthetic implementation\n');
  await writeFile(path.join(source, '.env'), 'SYNTHETIC_PLACEHOLDER=NO_REAL_SECRET\n');
  await writeFile(path.join(source, '.aws', 'credentials'), 'SYNTHETIC_PLACEHOLDER\n');
  await writeFile(path.join(source, '.git', 'config'), '[include]\npath=never-read-private-config\n');
  await writeFile(path.join(source, 'node_modules', 'never-read'), Buffer.alloc(2 * 1024 * 1024 + 1));
  await writeFile(path.join(source, '.gitignore'), 'deps/*.py\n*.tmp\n!keep.tmp\n');
  await writeFile(path.join(source, 'deps', 'helper.py'), '# Necessary ignored dependency\n');
  await writeFile(path.join(source, 'keep.tmp'), 'Synthetic permitted negation\n');
  await writeFile(path.join(source, 'discard.tmp'), 'Synthetic ignored\n');

  const defaultPreview = await inspectMissionSources([source]);
  assert.deepEqual(defaultPreview.files.map(file => file.path), ['keep.tmp', 'run.py']);
  assert.equal(defaultPreview.contents.has('.env'), false);
  assert.equal(defaultPreview.contents.has('.gitignore'), false);
  for (const name of ['.env', '.aws']) {
    const row = defaultPreview.excludedFiles.find(file => file.path === name);
    assert.equal(row.reasonCode, 'sensitive');
    assert.equal(row.canInclude, false);
  }
  const helper = defaultPreview.excludedFiles.find(file => file.path === 'deps/helper.py');
  assert.equal(helper.sourcePath, path.join(source, 'deps', 'helper.py'));
  assert.equal(helper.canInclude, true);
  assert.ok(sourcePickerRows({ selections: [source], review: true, preview: defaultPreview }).some(row => row.excluded && row.path === '.env' && row.disabled));
  await assert.rejects(inspectMissionSources([source], { includeIgnoredPaths: ['.env'] }), /不能选回/);
  await assert.rejects(inspectMissionSources([source], { includeIgnoredPaths: ['deps'] }), /不存在或不在选择范围/);
  await assert.rejects(inspectMissionSources([source], { includeIgnoredPaths: ['../escape'] }));

  const confirmed = await inspectMissionSources([source], { includeIgnoredPaths: ['deps/helper.py'] });
  assert.deepEqual(confirmed.files.map(file => file.path), ['deps/helper.py', 'keep.tmp', 'run.py']);
  assert.equal(confirmed.files[0].includedIgnored, true);
  assert.notEqual(confirmed.reviewDigest, defaultPreview.reviewDigest);
  const staged = await stageMissionSources(staging, confirmed.selections, confirmed.files, optionsFor(confirmed));
  try {
    assert.deepEqual(staged.files, confirmed.files);
    assert.deepEqual((await readdir(staged.repository)).filter(name => name !== '.git').sort(), ['deps', 'keep.tmp', 'run.py']);
    assert.deepEqual(await readFile(path.join(staged.repository, 'deps/helper.py')), confirmed.contents.get('deps/helper.py'));
    assert.equal(hash(await readFile(path.join(staged.repository, 'run.py'))), confirmed.files.find(file => file.path === 'run.py').digest);
  } finally { await staged.cleanup(); }

  await writeFile(path.join(source, '.gitignore'), '# Policy comment changed without changing accepted files\ndeps/*.py\n*.tmp\n!keep.tmp\n');
  const changedPolicy = await inspectMissionSources([source], { includeIgnoredPaths: ['deps/helper.py'] });
  assert.deepEqual(changedPolicy.files, confirmed.files);
  assert.notEqual(changedPolicy.sourcePolicy.digest, confirmed.sourcePolicy.digest);
  await assert.rejects(stageMissionSources(staging, confirmed.selections, confirmed.files, optionsFor(confirmed)), /导入规则自选择后已变化/);
  assert.deepEqual(await readdir(staging), [], 'stale confirmation creates no copied task');
  await writeFile(path.join(source, 'run.py'), '# Changed source after confirmation\n');
  await assert.rejects(stageMissionSources(staging, changedPolicy.selections, changedPolicy.files, optionsFor(changedPolicy)), /自选择后已变化/);

  const blank = await inspectMissionSources([]);
  assert.deepEqual(blank.files, []);
  assert.equal(blank.generatedFiles.length, 1);
  assert.equal(blank.generatedFiles[0].path, 'run.py');
  assert.ok(sourcePickerRows({ review: true, preview: blank }).some(row => row.generated && row.disabled));
  const scaffold = await stageMissionSources(staging, [], [], optionsFor(blank));
  try {
    assert.equal(hash(await readFile(path.join(scaffold.repository, 'run.py'))), blank.generatedFiles[0].digest);
    assert.deepEqual(scaffold.files, blank.generatedFiles);
  } finally { await scaffold.cleanup(); }
  console.log(JSON.stringify({ check: 'mission-source-boundary', elapsedMs: Math.round(performance.now() - started),
    outcomes: ['credential exclusion without body import', 'native gitignore negation', 'explicit per-file dependency opt-in',
      'exact staging identity', 'policy/source drift refusal', 'generated entry visible'], models: 0, hardware: 0 }));
} finally {
  assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
