import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, readdir, lstat, unlink, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

// Upstream-owned regressions derived from the independently frozen acceptance.
// Failed worker candidates are not imported or represented as accepted.
// All invocations are local stubs: no model, GPU, network or child process.
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = path.resolve(source, '.operator-studio-local', 'recovery-regressions');
await mkdir(path.join(checks, 'w'), { recursive: true });
const fixtures = await mkdtemp(path.join(checks, 'w', 'c-'));
const api = await import(pathToFileURL(path.join(source, 'scripts/run-g-local-core-batch.mjs')));
const mission = api.planLocalCoreBatch({}).missions[0];
const second = api.planLocalCoreBatch({}).missions[1];
const hash = value => createHash('sha256').update(value).digest('hex');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const exists = async file => { try { await lstat(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
const ledger = root => path.join(root, 'batch.json');
let ordinal = 0;
const fresh = async () => { const root = path.join(fixtures, String(++ordinal)); await mkdir(root); return root; };
const plan = (root, resume = false, extra = {}) => api.planLocalCoreBatch({ missions: mission.id, budgetMs: 60000,
  runtime: 'check-runtime', ...(resume ? { resume: root } : { batchRoot: root }), ...extra }, { root: source });
const summary = id => ({ schemaVersion: 'operator-studio.gpu-agent-e2e/v1', families: [id],
  outcome: 'full_success', fullSuccess: true, summaries: [{ family: id, localCore: {
    schemaVersion: 'operator-studio.g-local-core-acceptance/v1', missionId: 'MIS_FIXTURE', outcome: 'delivered',
    newCandidateFullyCorrect: true, adopted: true, beyondNoise: true, stopConfirmed: true, reasons: [] } }] });
const emit = () => {};
const call = (p, invokeMission) => api.runLocalCoreBatch(p, { emit, invokeMission, now: () => '2026-09-22T00:00:00.000Z' });
const receipt = async (m, context, overrides = {}) => {
  const runRoot = path.join(context.runsDir, m.id.replace(/[^A-Za-z0-9._-]/gu, '_'), 'r');
  await mkdir(runRoot, { recursive: true });
  await writeFile(path.join(runRoot, 'summary.json'), JSON.stringify(summary(m.id)));
  return { exit: { code: 0, signal: null }, stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: '', ...overrides };
};
const seed = async (root, options = {}, invoke = receipt) => call(plan(root, false, options), invoke);
const refusal = async (p, code, { unchanged = true } = {}) => {
  const old = await exists(ledger(p.batchRoot)) ? await readFile(ledger(p.batchRoot)) : null;
  let calls = 0;
  await assert.rejects(call(p, async (m, c) => { calls++; return receipt(m, c); }), e => e?.code === code,
    `expected ${code}`);
  assert.equal(calls, 0, 'refusal invoked a Mission');
  if (unchanged && old) assert.equal(hash(await readFile(ledger(p.batchRoot))), hash(old), 'refusal rewrote ledger');
  assert.equal(await exists(path.join(p.batchRoot, '.batch-run.lock')), false, 'owner lock leaked');
};
const check = test;

await check('fresh-started-marker-runtime-and-identical-resume', async () => {
  const root = await fresh(); let calls = 0;
  await seed(root, {}, async (m, c) => {
    calls++; assert.equal(c.runtime, 'check-runtime');
    const current = await json(ledger(root));
    assert.equal(current.recovery.schemaVersion, 'operator-studio.g-local-core-recovery/v1');
    assert.equal(current.recovery.entries[m.id].state, 'started');
    return receipt(m, c);
  });
  assert.equal(calls, 1);
  const settled = await json(ledger(root)); assert.equal(settled.recovery.entries[mission.id].state, 'settled');
  const next = await call(plan(root, true), async () => { calls++; throw new Error('unexpected invoke'); });
  assert.equal(calls, 1); assert.equal(next.results[0].reused, true);
  assert.equal(await exists(path.join(root, '.batch-run.lock')), false);
});
await check('runtime-budget-mission-and-threshold-drift', async () => {
  for (const kind of ['runtime', 'budget', 'mission', 'threshold']) {
    const root = await fresh(); await seed(root); const p = plan(root, true);
    if (kind === 'runtime') p.runtime = 'changed';
    if (kind === 'budget') p.budgetMs++;
    if (kind === 'mission') p.missions = p.missions.map(m => ({ ...m, title: `${m.title || ''} changed` }));
    if (kind === 'threshold') p.thresholds = { ...p.thresholds, fullyCorrect: 0 };
    await refusal(p, 'G_LOCAL_RESUME_IDENTITY_MISMATCH');
  }
});
await check('structural-key-order-does-not-change-identity', async () => {
  const root = await fresh(); await seed(root); const value = await json(ledger(root));
  assert(value.recovery?.identity); value.recovery.identity = Object.fromEntries(Object.entries(value.recovery.identity).reverse());
  await writeFile(ledger(root), JSON.stringify(value)); let calls = 0;
  const next = await call(plan(root, true), async (m, c) => { calls++; return receipt(m, c); });
  assert.equal(calls, 0); assert.equal(next.results[0].reused, true);
});
await check('legacy-root-and-corrupt-ledger-refused', async () => {
  const legacy = await fresh(); await mkdir(path.join(legacy, 'runs', mission.id), { recursive: true });
  await writeFile(path.join(legacy, 'runs', mission.id, 'summary.json'), JSON.stringify(summary(mission.id)));
  await refusal(plan(legacy, true), 'G_LOCAL_RESUME_LEGACY');
  const corrupt = await fresh(); await writeFile(ledger(corrupt), '{broken');
  await refusal(plan(corrupt, true), 'G_LOCAL_RESUME_INVALID');
});
await check('orphan-mission-directory-prevents-any-dispatch', async () => {
  const root = await fresh(); await seed(root, { missions: `${mission.id},${second.id}` });
  const value = await json(ledger(root)); assert(value.recovery?.entries);
  delete value.recovery.entries[second.id]; await writeFile(ledger(root), JSON.stringify(value));
  await refusal(plan(root, true, { missions: `${mission.id},${second.id}` }), 'G_LOCAL_RESUME_UNSETTLED');
});
await check('throw-retains-started-and-releases-owned-lock', async () => {
  const root = await fresh(); const thrown = Object.assign(new Error('controlled invocation failure'), { code: 'CHECK_INVOKE_THROW' });
  await assert.rejects(seed(root, {}, async () => { throw thrown; }), e => e === thrown || (e?.code === 'G_LOCAL_RESUME_UNSETTLED' && e.message.includes(thrown.message)));
  const value = await json(ledger(root)); assert.equal(value.recovery.entries[mission.id].state, 'started');
  assert.equal(await exists(path.join(root, '.batch-run.lock')), false);
  await refusal(plan(root, true), 'G_LOCAL_RESUME_UNSETTLED');
});
await check('known-nonzero-no-summary-is-settled-and-preserved', async () => {
  const root = await fresh(); const initial = await seed(root, {}, async () => ({ exit: { code: 7, signal: null }, stdout: '', stderr: 'controlled failure' }));
  let calls = 0; const resumed = await call(plan(root, true), async () => { calls++; throw new Error('unexpected invoke'); });
  assert.equal(calls, 0); assert.equal(initial.results[0].exitCode, 7); assert.equal(resumed.results[0].exitCode, 7);
  assert.equal(resumed.results[0].signal, null); assert.equal(resumed.results[0].failure, initial.results[0].failure);
});
await check('summary-byte-tamper-corruption-and-missing-refused', async () => {
  for (const mode of ['bytes', 'corrupt', 'missing']) {
    const root = await fresh(); const done = await seed(root); const file = path.join(done.results[0].runRoot, 'summary.json');
    if (mode === 'missing') await unlink(file);
    else await writeFile(file, mode === 'corrupt' ? '{broken' : `${await readFile(file, 'utf8')}\n`);
    await refusal(plan(root, true), 'G_LOCAL_RESUME_INVALID');
  }
});
await check('wrong-summary-identity-never-settles', async () => {
  const root = await fresh();
  await assert.rejects(seed(root, {}, async (m, c) => {
    const response = await receipt(m, c); const runRoot = api.retainedRootFromStdout(response.stdout);
    await writeFile(path.join(runRoot, 'summary.json'), JSON.stringify(summary(second.id))); return response;
  }), e => e?.code === 'G_LOCAL_RESUME_INVALID');
  assert.equal((await json(ledger(root))).recovery.entries[mission.id].state, 'started');
});
await check('outside-run-root-never-adopted', async () => {
  const root = await fresh(); const outside = await fresh(); await writeFile(path.join(outside, 'summary.json'), JSON.stringify(summary(mission.id)));
  await assert.rejects(seed(root, {}, async () => ({ exit: { code: 0, signal: null },
    stdout: `[gpu-agent-e2e] retained artifacts: ${outside}\n`, stderr: '' })), e => e?.code === 'G_LOCAL_RESUME_INVALID');
  assert.equal((await json(ledger(root))).recovery.entries[mission.id].state, 'started');
});
await check('fresh-existing-root-refused-without-overwrite', async () => {
  const root = await fresh(); await seed(root); await refusal(plan(root), 'G_LOCAL_BATCH_EXISTS');
  const other = await fresh(); await mkdir(path.join(other, 'runs')); await writeFile(path.join(other, 'runs', 'orphan'), 'x');
  await refusal(plan(other), 'G_LOCAL_BATCH_EXISTS');
});
await check('concurrent-call-busy-and-first-owner-cleans-lock', async () => {
  const root = await fresh(); let entered, release; const started = new Promise(r => { entered = r; });
  const hold = new Promise(r => { release = r; }); let calls = 0;
  const first = seed(root, {}, async (m, c) => { calls++; entered(); await hold; return receipt(m, c); });
  await started;
  try {
    await assert.rejects(call(plan(root), async (m, c) => { calls++; return receipt(m, c); }), e => e?.code === 'G_LOCAL_BATCH_BUSY');
    assert.equal(calls, 1); assert.equal(await exists(path.join(root, '.batch-run.lock')), true);
  } finally { release(); await first; }
  assert.equal(await exists(path.join(root, '.batch-run.lock')), false);
});
await check('only-genuinely-not-started-mission-may-run', async () => {
  const root = await fresh(); const options = { missions: `${mission.id},${second.id}` };
  await seed(root, options); const value = await json(ledger(root)); assert(value.recovery?.identity);
  // Independently construct a valid ledger with a settled first Mission and no
  // second intent. A new fixture has no second run directory: no deletion used.
  const target = await fresh(); await mkdir(path.join(target, 'runs'));
  const firstEntry = value.recovery.entries[mission.id];
  const copiedRun = path.join(target, 'runs', mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'), 'r');
  await mkdir(copiedRun, { recursive: true });
  await writeFile(path.join(copiedRun, 'summary.json'), await readFile(path.join(firstEntry.result.runRoot, 'summary.json')));
  firstEntry.result.runRoot = copiedRun; value.recovery.entries = { [mission.id]: firstEntry };
  value.batchRoot = target; value.results = [firstEntry.result];
  await writeFile(ledger(target), JSON.stringify(value)); const invoked = [];
  await assert.rejects(call(plan(target, true, options), async (m, c) => {
    invoked.push(m.id);
    const persisted = await json(ledger(target));
    assert.deepEqual(persisted.recovery.entries[mission.id], firstEntry);
    assert.equal(persisted.recovery.entries[second.id].state, 'started');
    throw Object.assign(new Error('stopped after durable intent'), { code: 'FIXTURE_STOP' });
  }), e => e.code === 'FIXTURE_STOP');
  const retained = await json(ledger(target));
  assert.deepEqual(retained.recovery.entries[mission.id], firstEntry);
  assert.equal(retained.recovery.entries[second.id].state, 'started');
  assert.deepEqual(invoked, [second.id]);
});

async function bytesIn(directory) { let total = 0; for (const name of await readdir(directory)) {
  const file = path.join(directory, name); const info = await lstat(file);
  assert.equal(info.isSymbolicLink(), false, 'check fixture became a link');
  total += info.isDirectory() ? await bytesIn(file) : info.size;
} return total; }
await check('fixture-size-bound', async () => assert((await bytesIn(fixtures)) <= 2 * 1024 * 1024));

await test('orphan ordinary file refuses before any invocation', async () => {
  const root = await fresh(); await seed(root);
  const value = await json(ledger(root));
  const target = await fresh(); await mkdir(path.join(target, 'runs'));
  value.batchRoot = target; value.recovery.entries = {}; value.results = [];
  await writeFile(ledger(target), JSON.stringify(value));
  await writeFile(path.join(target, 'runs', mission.id.replace(/[^A-Za-z0-9._-]/gu, '_')), 'orphan');
  await refusal(plan(target, true), 'G_LOCAL_RESUME_UNSETTLED');
});
await test('pre-existing lock is never cleared by a refused caller', async () => {
  const root = await fresh(); const lock = path.join(root, '.batch-run.lock');
  await writeFile(lock, 'owned by prior process'); let calls = 0;
  await assert.rejects(call(plan(root), async () => { calls++; }), e => e.code === 'G_LOCAL_BATCH_BUSY');
  assert.equal(calls, 0); assert.equal(await readFile(lock, 'utf8'), 'owned by prior process');
});
await test('a directory junction cannot redirect retained evidence', async t => {
  const root = await fresh(), outside = await fresh();
  await mkdir(path.join(root, 'runs'));
  const link = path.join(root, 'runs', 'redirect');
  try { await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip(error.code); return; } throw error; }
  const { recoveryEvidence } = await import('../scripts/g-local-core-recovery.mjs');
  await writeFile(path.join(outside, 'summary.json'), JSON.stringify(summary(mission.id)));
  await assert.rejects(recoveryEvidence(plan(root), mission, link, { code: 0, signal: null }),
    e => e.code === 'G_LOCAL_RESUME_INVALID');
  await unlink(link);
});
after(async () => {
  // Verify the resolved owned target before removing only this run's fixtures.
  const relative = path.relative(path.resolve(checks, 'w'), path.resolve(fixtures));
  assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  await rm(fixtures, { recursive: true, force: true });
});
