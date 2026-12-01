// Hardware-free regression for the G-LOCAL-CORE batch dispatcher
// `scripts/run-g-local-core-batch.mjs`.
//
// The dispatcher is the only thing that spends twelve GPU runs in a row, so the
// questions this file answers are the ones that would waste them: does an unknown
// or duplicated Mission id stop the batch before anything is spawned; are the
// §15.2 thresholds scaled to the set actually requested (and is a subset honestly
// reported as a subset rather than quietly compared against twelve); is a child
// that never printed its retained-artifacts line recorded as a failed Mission
// instead of a fabricated verdict; and does a Mission frozen as `near-optimal`
// that got adopted raise a finding instead of a pass.
//
// Everything here runs against injected ports. No GPU, no provider, no model, no
// child process, no network: `invokeMission` is a stub and `emit` is silenced.
// Importing the module must itself have no side effects, which the first case
// checks directly (nothing is created until a plan is actually executed).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DRIVER_SCRIPT, FAILURE_CLASSES, LOCAL_CORE_BATCH_SCHEMA_VERSION, MISSION_BUDGET_BOUNDS,
  classifyFailure, describeLocalCoreBatchPlan, parseBatchArguments, planLocalCoreBatch,
  retainedRootFromStdout, runBatchCli, runLocalCoreBatch, usage,
} from '../scripts/run-g-local-core-batch.mjs';

// The frozen usage block, resolved once: the error paths print it verbatim after
// the error message, and `--help` prints it alone.
const usageText = usage();
import { G_LOCAL_CORE_MISSIONS } from '../scripts/g-local-core-missions.mjs';

const silent = () => {};
// Real frozen ids, read from the set itself: a hardcoded id would let this file
// drift out of the frozen matrix without ever failing.
const AFFINE = G_LOCAL_CORE_MISSIONS[0];
const OTHER_FAMILY = G_LOCAL_CORE_MISSIONS.find((mission) => mission.family !== AFFINE.family);
const THIRD_FAMILY = G_LOCAL_CORE_MISSIONS.find((mission) => ![AFFINE.family, OTHER_FAMILY.family].includes(mission.family));
const FIXED_NOW = new Date('2026-09-21T00:00:00.000Z');

// The verdict the untouched driver really retains for a delivered Mission. Its
// `missionId` is the platform-created Mission id (`MIS_…`), not the batch family id:
// the driver mints it at run time, and a fixture that reuses the family id here stops
// standing in for the summary a real run produces.
const platformMissionIdFor = (family) => `MIS_${family.replace(/[^A-Za-z0-9]/gu, '').toUpperCase().slice(0, 8)}`;

const deliveredVerdict = (family) => ({
  schemaVersion: 'operator-studio.g-local-core-acceptance/v1',
  missionId: platformMissionIdFor(family), outcome: 'delivered', newCandidateFullyCorrect: true, adopted: true,
  beyondNoise: true, stopConfirmed: true, bestImprovement: 0.28, reasons: [],
});

const summaryFor = ({ family, verdict, outcome = 'full_success' }) => ({
  schemaVersion: 'operator-studio.gpu-agent-e2e/v1',
  outcome, fullSuccess: outcome === 'full_success',
  families: [family],
  summaries: [{ family, localCore: verdict }],
  modelObservationSummary: { total: 1, observed: 1 },
  config: { observedTarget: { backend: 'local-shared-gpu' } },
});

// A Mission the driver gave up on: it retained a summary saying `fetch failed`
// and no verdict.
const failedSummaryFor = ({ family, message = 'fetch failed' }) => ({
  schemaVersion: 'operator-studio.gpu-agent-e2e/v1',
  outcome: 'failure', fullSuccess: false, failure: { message, code: null },
  families: [family], summaries: [],
});

// The real death of the detached Runtime on this host: an unhandled `read
// ENOTCONN` raised on a child_process socket inside `execFile`. Reproduced
// verbatim from a retained `production-home/logs/runtime.log`.
const HOST_RACE_RUNTIME_LOG = `[client-runtime] local api listening on http://127.0.0.1:62888
node:events:497
      throw er; // Unhandled 'error' event
      ^

Error: read ENOTCONN
    at tryReadStart (node:net:717:20)
    at Socket._read (node:net:732:5)
    at createSocket (node:internal/child_process:335:14)
    at ChildProcess.spawn (node:internal/child_process:450:23)
    at execFile (node:child_process:349:17)
Emitted 'error' event on Socket instance at:
    at emitErrorNT (node:internal/streams/destroy:170:8)
    at process.processTicksAndRejections (node:internal/process/task_queues:89:21) {
  errno: -4053,
  code: 'ENOTCONN',
  syscall: 'read'
}

Node.js v22.23.2
`;
// A Runtime that stayed up and simply answered.
const HEALTHY_RUNTIME_LOG = '[client-runtime] local api listening on http://127.0.0.1:52613\n';

const withTempRoot = async (body) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gloc-batch-test-'));
  try { return await body(root); } finally { await rm(root, { recursive: true, force: true }); }
};

test('importing the dispatcher creates nothing', () => {
  // The plan is pure; a batch root only appears when a batch is actually executed.
  const plan = planLocalCoreBatch({}, { now: FIXED_NOW, root: os.tmpdir() });
  assert.equal(existsSync(plan.batchRoot), false);
  assert.equal(DRIVER_SCRIPT, 'scripts/e2e-shared-gpu-agent-iteration.mjs');
});

test('the default batch is the full frozen twelve with §15.2 thresholds', () => {
  const plan = planLocalCoreBatch({}, { now: FIXED_NOW, root: os.tmpdir() });
  assert.equal(plan.missions.length, 12);
  assert.equal(plan.full, true);
  assert.equal(plan.total, 12);
  assert.equal(plan.budgetMs, MISSION_BUDGET_BOUNDS.max);
  assert.deepEqual(plan.thresholds, {
    terminal: 12, resourceReleased: 12, fullyCorrect: 11, beyondNoise: 3, families: 6,
  });
  // Planning twice with the same clock is the same plan: no hidden state.
  assert.deepEqual(planLocalCoreBatch({}, { now: FIXED_NOW, root: os.tmpdir() }), plan);
});

test('a subset is scaled to itself and reported as a subset, never as the gate', () => {
  const plan = planLocalCoreBatch({ missions: AFFINE.id }, { now: FIXED_NOW, root: os.tmpdir() });
  assert.equal(plan.total, 1);
  assert.equal(plan.full, false, 'one Mission is a smoke, not the twelve-Mission gate');
  assert.deepEqual(plan.thresholds, {
    terminal: 1, resourceReleased: 1, fullyCorrect: 1, beyondNoise: 1, families: 1,
  });
  // A two-Mission slice must not silently claim a third family or a second gain.
  const two = planLocalCoreBatch({ missions: `${AFFINE.id},${OTHER_FAMILY.id}` }, { now: FIXED_NOW, root: os.tmpdir() });
  assert.equal(two.thresholds.fullyCorrect, 2);
  assert.equal(two.thresholds.beyondNoise, 1);
  assert.equal(two.thresholds.families, 2);
});

test('an unknown, duplicated or malformed Mission id stops the batch before anything runs', () => {
  const family = AFFINE.family;
  for (const missions of [`${family}@999x999`, family, 'g-local-core', 'affine@32x256-typo']) {
    assert.throws(() => planLocalCoreBatch({ missions }, { now: FIXED_NOW, root: os.tmpdir() }),
      /Unknown G-LOCAL-CORE Mission|at least one Mission/u, missions);
  }
  // Surrounding whitespace is trimmed, exactly as the driver trims its own
  // E2E_GPU_FAMILIES entries: a padded id is the same Mission, not an unknown one.
  assert.equal(planLocalCoreBatch({ missions: `${AFFINE.id} , ${OTHER_FAMILY.id} ` }, { now: FIXED_NOW, root: os.tmpdir() }).total, 2);
  assert.throws(() => planLocalCoreBatch({ missions: `${AFFINE.id},${AFFINE.id}` }, { now: FIXED_NOW, root: os.tmpdir() }),
    /may not be dispatched twice/u);
  assert.throws(() => planLocalCoreBatch({ missions: '' }, { now: FIXED_NOW, root: os.tmpdir() }),
    /Unknown G-LOCAL-CORE Mission|at least one Mission/u);
});

test('the per-Mission budget may be tightened but never widened past the driver bound', () => {
  const tight = planLocalCoreBatch({ budgetMs: '60000' }, { now: FIXED_NOW, root: os.tmpdir() });
  assert.equal(tight.budgetMs, 60000);
  for (const budgetMs of [String(MISSION_BUDGET_BOUNDS.min - 1), String(MISSION_BUDGET_BOUNDS.max + 1), '60000.5', 'forever']) {
    assert.throws(() => planLocalCoreBatch({ budgetMs }, { now: FIXED_NOW, root: os.tmpdir() }), /budget-ms/u, budgetMs);
  }
  assert.throws(() => planLocalCoreBatch({ runtime: '   ' }, { now: FIXED_NOW, root: os.tmpdir() }), /runtime/u);
});

test('arguments are parsed before any Mission resolution, and an unknown flag is an error', () => {
  assert.deepEqual(parseBatchArguments([`--missions=${AFFINE.id}`, '--budget-ms=60000']),
    { missions: AFFINE.id, resume: null, budgetMs: '60000', runtime: null, batchRoot: null, now: null });
  assert.deepEqual(parseBatchArguments(['--help']), { help: true });
  assert.throws(() => parseBatchArguments(['--nope=1']), /Unrecognised argument/u);
  assert.throws(() => parseBatchArguments(['missions=affine']), /Unrecognised argument/u);
});

// The five supported value flags, with the option key the parser settles on. Every
// case below is expressed against this table so a new flag cannot be added to the
// parser without a decision about its admission rules here.
const VALUE_FLAG_CASES = [
  ['missions', 'missions'], ['resume', 'resume'], ['budget-ms', 'budgetMs'],
  ['runtime', 'runtime'], ['batch-root', 'batchRoot'],
];

test('every value flag requires a value: missing and blank forms are rejected', () => {
  for (const [flag] of VALUE_FLAG_CASES) {
    // Bare `--missions` (no `=`) is the original admission bug: it used to fall
    // through to "all twelve" instead of refusing an argument nobody completed.
    assert.throws(() => parseBatchArguments([`--${flag}`]), /requires a value/u, `--${flag}`);
    // A present but blank value is a different argument than an absent one, and is
    // equally malformed: `--missions=` must never expand to the full frozen set.
    assert.throws(() => parseBatchArguments([`--${flag}=`]), /non-blank value/u, `--${flag}=`);
    assert.throws(() => parseBatchArguments([`--${flag}=   `]), /non-blank value/u, `--${flag}=   `);
    assert.throws(() => parseBatchArguments([`--${flag}=\t `]), /non-blank value/u, `--${flag}=tab`);
  }
  // The check happens before planning, so a malformed flag cannot reach the planner.
  for (const flag of ['missions', 'resume', 'budget-ms', 'runtime', 'batch-root']) {
    assert.throws(() => parseBatchArguments([`--${flag}`]), /requires a value/u, flag);
  }
});

test('a repeated value flag is rejected even when both values are identical', () => {
  for (const [flag, key] of VALUE_FLAG_CASES) {
    assert.throws(() => parseBatchArguments([`--${flag}=${AFFINE.id}`, `--${flag}=${OTHER_FAMILY.id}`]),
      /may not be repeated/u, flag);
    // Identical repetition is still repetition: the second occurrence would
    // otherwise look like a no-op while quietly overriding the first.
    assert.throws(() => parseBatchArguments([`--${flag}=x`, `--${flag}=x`]),
      /may not be repeated/u, `${flag} twice`);
    assert.equal(typeof key, 'string');
  }
});

test('valid values, embedded equals, help and defaults survive the admission rules', () => {
  // Every flag keeps its verbatim, untrimmed value; trimming is the planner's job.
  assert.deepEqual(parseBatchArguments([`--missions=${AFFINE.id}`]), {
    missions: AFFINE.id, resume: null, budgetMs: null, runtime: null, batchRoot: null, now: null,
  });
  // An embedded `=` belongs to the value, not to a second name/value split.
  const embedded = parseBatchArguments(['--runtime=a=b=c']);
  assert.equal(embedded.runtime, 'a=b=c');
  assert.equal(parseBatchArguments(['--missions=a=b']).missions, 'a=b');
  // And the untrimmed value survives the parser, so the planner still trims it.
  assert.equal(parseBatchArguments([`--missions= ${AFFINE.id} `]).missions, ` ${AFFINE.id} `);
  assert.equal(parseBatchArguments(['--batch-root= /tmp/x ']).batchRoot, ' /tmp/x ');
  // No flags at all is the documented default: the frozen twelve, chosen by planning.
  assert.deepEqual(parseBatchArguments([]), {
    missions: null, resume: null, budgetMs: null, runtime: null, batchRoot: null, now: null,
  });
  // Help exits when encountered; an earlier malformed option still rejects.
  assert.deepEqual(parseBatchArguments(['--help']), { help: true });
  assert.deepEqual(parseBatchArguments(['-h']), { help: true });
  assert.deepEqual(parseBatchArguments(['--help', '--missions']), { help: true });
  assert.throws(() => parseBatchArguments(['--missions', '--help']), /requires a value/u);
  assert.deepEqual(parseBatchArguments([`--missions=${AFFINE.id}`, '--help']), { help: true });
  // All five value flags together, one each, is legal and stays ordered verbatim.
  assert.deepEqual(parseBatchArguments([
    `--missions=${AFFINE.id}`, '--resume=/tmp/r', '--budget-ms=60000',
    '--runtime=local', '--batch-root=/tmp/b',
  ]), {
    missions: AFFINE.id, resume: '/tmp/r', budgetMs: '60000', runtime: 'local', batchRoot: '/tmp/b', now: null,
  });
  // An unknown flag is still an error, whether it looks like a value flag or not.
  assert.throws(() => parseBatchArguments(['--nope']), /Unrecognised argument/u);
  assert.throws(() => parseBatchArguments(['--batch-roots=/tmp/b']), /Unrecognised argument/u);
});

test('the run root is taken only from the child own retained-artifacts line', () => {
  const line = '[gpu-agent-e2e] retained artifacts: C:\\runs\\shared-gpu-abc';
  assert.equal(retainedRootFromStdout(`noise\n${line}\nmore noise\n`), 'C:\\runs\\shared-gpu-abc');
  // Zero or several such lines is an unproven run root, never a guess.
  assert.throws(() => retainedRootFromStdout('noise only'), /exactly one/u);
  assert.throws(() => retainedRootFromStdout(`${line}\n${line}\n`), /exactly one/u);
});

test('each Mission keeps its own child verdict, and a child that proved nothing fails on its own', async () => {
  await withTempRoot(async (root) => {
    const plan = planLocalCoreBatch({ missions: `${AFFINE.id},${OTHER_FAMILY.id}` }, { now: FIXED_NOW, root });
    const verdicts = { [AFFINE.id]: deliveredVerdict(AFFINE.id) };
    const { report, results, gateMet } = await runLocalCoreBatch(plan, {
      emit: silent, now: () => FIXED_NOW.toISOString(),
      invokeMission: async (mission) => {
        const runRoot = path.join(plan.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'));
        await mkdir(runRoot, { recursive: true });
        // The second Mission never printed a retained-artifacts line: a crashed child.
        if (!verdicts[mission.id]) return { exit: { code: 1, signal: null }, stdout: 'boom\n', stderr: 'crash' };
        await writeFile(path.join(runRoot, 'summary.json'),
          JSON.stringify(summaryFor({ family: mission.id, verdict: verdicts[mission.id] })));
        return { exit: { code: 0, signal: null },
          stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: '' };
      },
    });
    assert.equal(results.length, 2);
    assert.equal(results[0].verdict.outcome, 'delivered');
    assert.equal(results[0].reused, false);
    // The Mission that never settled carries its failure, not a borrowed verdict.
    assert.equal(results[1].verdict, null);
    assert.equal(results[1].runRoot, null);
    assert.match(results[1].failure, /exactly one|exited 1/u);
    assert.equal(report.missions[1].verdict, null);
    assert.equal(report.rollup.missions, 2);
    assert.equal(report.rollup.fullyCorrect, 1);
    assert.equal(report.rollup.failures, 1);
    assert.equal(gateMet, false);
    // Only thresholds the set actually missed are unmet: one delivered Mission of
    // two satisfies the scaled beyond-noise bar but not the family/terminal bars.
    assert.deepEqual(report.unmet.sort(),
      ['families: 1/2', 'fullyCorrect: 1/2', 'terminal: 1/2', 'resourceReleased: 1/2'].sort());
    assert.equal(report.note.includes('subset'), true);
    // The ledger and both reports were written, so an interrupted batch is still auditable.
    for (const name of ['batch.json', 'g-local-core-batch.json', 'children.json']) {
      assert.equal(existsSync(path.join(plan.batchRoot, name)), true, name);
    }
  });
});

test('a near-optimal Mission that got adopted is a finding, not a pass', async () => {
  await withTempRoot(async (root) => {
    const nearOptimal = G_LOCAL_CORE_MISSIONS.find((mission) => mission.headroom === 'near-optimal');
    assert.ok(nearOptimal, 'the frozen set must keep its near-optimal specifications');
    const all = G_LOCAL_CORE_MISSIONS.map((mission) => mission.id).join(',');
    const plan = planLocalCoreBatch({ missions: all }, { now: FIXED_NOW, root });
    const { report, gateMet } = await runLocalCoreBatch(plan, {
      emit: silent, now: () => FIXED_NOW.toISOString(),
      invokeMission: async (mission) => {
        const runRoot = path.join(plan.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'));
        await mkdir(runRoot, { recursive: true });
        // The near-optimal Mission is adopted: the baseline was not near-optimal.
        // Every Mission is delivered and adopted, including the near-optimal two.
        const verdict = { ...deliveredVerdict(mission.id), adopted: true };
        await writeFile(path.join(runRoot, 'summary.json'),
          JSON.stringify(summaryFor({ family: mission.id, verdict })));
        return { exit: { code: 0, signal: null },
          stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: '' };
      },
    });
    assert.deepEqual(report.unmet, []);
    // Every specification frozen as near-optimal is its own violation: each one
    // adopted means that baseline was not near-optimal.
    const nearOptimalIds = G_LOCAL_CORE_MISSIONS.filter((mission) => mission.headroom === 'near-optimal')
      .map((mission) => mission.id);
    assert.equal(report.headroomViolations.length, nearOptimalIds.length);
    const violations = report.headroomViolations.join(' | ');
    for (const id of nearOptimalIds) {
      assert.match(violations, new RegExp(id, 'u'));
    }
    assert.equal(gateMet, false, 'a violated near-optimal specification blocks the gate');
    assert.equal(report.fullGate, true);
    assert.equal(report.rollup.fullyCorrect, 12);
    assert.equal(report.rollup.beyondNoise, 12);
  });
});

test('--resume reuses settled Missions instead of spending the GPU on them again', async () => {
  await withTempRoot(async (root) => {
    const missions = `${AFFINE.id},${OTHER_FAMILY.id}`;
    const plan = planLocalCoreBatch({ missions, batchRoot: root });
    // Only a real settled ledger is execution-authoritative; a hand-made summary
    // without durable invocation/exit evidence is legacy and cannot resume.
    await runLocalCoreBatch(plan, {
      emit: silent, now: () => FIXED_NOW.toISOString(),
      invokeMission: async (mission) => {
        const runRoot = path.join(plan.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'), 'retained');
        await mkdir(runRoot, { recursive: true });
        await writeFile(path.join(runRoot, 'summary.json'),
          JSON.stringify(summaryFor({ family: mission.id, verdict: deliveredVerdict(mission.id) })));
        return { exit: { code: 0, signal: null },
          stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: '' };
      },
    });
    const resumed = planLocalCoreBatch({ missions, resume: root });
    assert.equal(resumed.resume, true);
    const invoked = [];
    const { results } = await runLocalCoreBatch(resumed, { emit: silent,
      invokeMission: async mission => { invoked.push(mission.id); throw new Error('unexpected invocation'); } });
    assert.deepEqual(invoked, [], 'settled Missions must not be re-run');
    assert.equal(results[0].reused, true);
    assert.equal(results[0].verdict.outcome, 'delivered');
    assert.equal(results[1].reused, true);
    assert.equal(results.length, 2);
  });
});

test('resume rejects coordinated result-field changes even when both ledger copies agree', async () => {
  await withTempRoot(async root => {
    const plan = planLocalCoreBatch({ missions: AFFINE.id, batchRoot: root });
    await runLocalCoreBatch(plan, { emit: silent, invokeMission: async mission => {
      const runRoot = path.join(plan.runsDir, 'retained');
      await mkdir(runRoot, { recursive: true });
      await writeFile(path.join(runRoot, 'summary.json'),
        JSON.stringify(summaryFor({ family: mission.id, verdict: deliveredVerdict(mission.id) })));
      return { exit: { code: 0, signal: null }, stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: '' };
    } });
    const ledgerPath = path.join(root, 'batch.json');
    const original = JSON.parse(await readFile(ledgerPath, 'utf8'));
    const mutations = { verdict: { ...deliveredVerdict(AFFINE.id), beyondNoise: false },
      attemptOutcome: 'invented', fullSuccess: false, failure: 'invented',
      modelObservation: { observed: 999 }, observedTarget: { backend: 'other' } };
    let calls = 0;
    for (const [key, value] of Object.entries(mutations)) {
      const changed = structuredClone(original);
      changed.results[0][key] = value;
      changed.recovery.entries[AFFINE.id].result[key] = value;
      const bytes = JSON.stringify(changed);
      await writeFile(ledgerPath, bytes);
      await assert.rejects(runLocalCoreBatch({ ...plan, resume: true }, { emit: silent,
        invokeMission: async () => { calls++; throw Error('must not invoke'); } }),
      error => error.code === 'G_LOCAL_RESUME_INVALID', key);
      assert.equal(await readFile(ledgerPath, 'utf8'), bytes, 'refusal must preserve evidence');
    }
    assert.equal(calls, 0);
  });
});

test('a known failed exit without summary cannot acquire a forged passing verdict on resume', async () => {
  await withTempRoot(async root => {
    const plan = planLocalCoreBatch({ missions: AFFINE.id, batchRoot: root });
    await runLocalCoreBatch(plan, { emit: silent,
      invokeMission: async () => ({ exit: { code: 7, signal: null }, stdout: '', stderr: 'known failure' }) });
    const ledgerPath = path.join(root, 'batch.json');
    const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
    ledger.results[0].verdict = deliveredVerdict(AFFINE.id);
    ledger.recovery.entries[AFFINE.id].result.verdict = deliveredVerdict(AFFINE.id);
    await writeFile(ledgerPath, JSON.stringify(ledger));
    let calls = 0;
    await assert.rejects(runLocalCoreBatch({ ...plan, resume: true }, { emit: silent,
      invokeMission: async () => { calls++; } }), error => error.code === 'G_LOCAL_RESUME_INVALID');
    assert.equal(calls, 0);
  });
});

test('resume preserves original diagnostics when an unhashed runtime log changes', async () => {
  await withTempRoot(async root => {
    const plan = planLocalCoreBatch({ missions: AFFINE.id, batchRoot: root });
    const first = await runLocalCoreBatch(plan, { emit: silent, invokeMission: async mission => {
      const runRoot = path.join(plan.runsDir, 'retained');
      await mkdir(path.join(runRoot, 'production-home', 'logs'), { recursive: true });
      await writeFile(path.join(runRoot, 'summary.json'), JSON.stringify(failedSummaryFor({ family: mission.id })));
      await writeFile(path.join(runRoot, 'production-home', 'logs', 'runtime.log'), HOST_RACE_RUNTIME_LOG);
      return { exit: { code: 1, signal: null }, stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: 'original' };
    } });
    await writeFile(first.results[0].runtimeLog, HEALTHY_RUNTIME_LOG);
    let calls = 0;
    const resumed = await runLocalCoreBatch({ ...plan, resume: true }, { emit: silent,
      invokeMission: async () => { calls++; } });
    assert.equal(calls, 0);
    assert.deepEqual(resumed.results[0], { ...first.results[0], reused: true });
  });
});

// The identity binding between a Mission and its retained summary is the batch-scoped
// family id. `localCore.missionId` is a different namespace (the platform mints it at run
// time), so it is checked for shape only — but the family check must still refuse a summary
// that belongs to another Mission, and a refused summary must leave nothing settled.
test('a summary that names another Mission never settles', async () => {
  await withTempRoot(async (root) => {
    const plan = planLocalCoreBatch({ missions: AFFINE.id }, { now: FIXED_NOW, root });
    await assert.rejects(runLocalCoreBatch(plan, {
      emit: silent, now: () => FIXED_NOW.toISOString(),
      invokeMission: async (mission) => {
        const runRoot = path.join(plan.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'));
        await mkdir(runRoot, { recursive: true });
        // The run root is this Mission's; the summary it retained is not.
        await writeFile(path.join(runRoot, 'summary.json'),
          JSON.stringify(summaryFor({ family: OTHER_FAMILY.id, verdict: deliveredVerdict(OTHER_FAMILY.id) })));
        return { exit: { code: 0, signal: null },
          stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: '' };
      },
    }), (error) => error.code === 'G_LOCAL_RESUME_INVALID', 'a foreign summary must not settle');
    const ledger = JSON.parse(await readFile(path.join(plan.batchRoot, 'batch.json'), 'utf8'));
    assert.deepEqual(ledger.results, [], 'no result may be recorded from a foreign summary');
    assert.equal(ledger.recovery.entries[AFFINE.id].state, 'started');
  });
});

test('a verdict whose platform Mission id is present but blank is refused', async () => {
  await withTempRoot(async (root) => {
    const plan = planLocalCoreBatch({ missions: AFFINE.id }, { now: FIXED_NOW, root });
    await assert.rejects(runLocalCoreBatch(plan, {
      emit: silent, now: () => FIXED_NOW.toISOString(),
      invokeMission: async (mission) => {
        const runRoot = path.join(plan.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'));
        await mkdir(runRoot, { recursive: true });
        const verdict = { ...deliveredVerdict(mission.id), missionId: '   ' };
        await writeFile(path.join(runRoot, 'summary.json'),
          JSON.stringify(summaryFor({ family: mission.id, verdict })));
        return { exit: { code: 0, signal: null },
          stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: '' };
      },
    }), (error) => error.code === 'G_LOCAL_RESUME_INVALID', 'a blank platform Mission id must not settle');
  });
});

// The whole point of the classification: a Mission the host killed must not read
// the same as a Mission the product failed. It is a reporting class only, so this
// also checks that it buys the Mission nothing — the gate still fails.
test('a Mission the host killed is named as a host kill, and still fails the gate', async () => {
  await withTempRoot(async (root) => {
    const plan = planLocalCoreBatch({ missions: `${AFFINE.id},${OTHER_FAMILY.id}` }, { now: FIXED_NOW, root });
    const { report, results, gateMet } = await runLocalCoreBatch(plan, {
      emit: silent, now: () => FIXED_NOW.toISOString(),
      invokeMission: async (mission) => {
        const runRoot = path.join(plan.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'), 'shared-gpu-run');
        await mkdir(path.join(runRoot, 'production-home', 'logs'), { recursive: true });
        await writeFile(path.join(runRoot, 'summary.json'), JSON.stringify(failedSummaryFor({ family: mission.id })));
        await writeFile(path.join(runRoot, 'production-home', 'logs', 'runtime.log'),
          mission.id === AFFINE.id ? HOST_RACE_RUNTIME_LOG : HEALTHY_RUNTIME_LOG);
        return { exit: { code: 1, signal: null },
          stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: 'boom' };
      },
    });
    // The symptom the driver saw is still recorded; the cause sits beside it.
    assert.equal(results[0].failure, 'fetch failed');
    assert.equal(results[0].failureClass, 'runtime-killed-by-host-socket-race');
    assert.equal(results[0].runtimeLog, path.join(results[0].runRoot, 'production-home', 'logs', 'runtime.log'));
    // A Runtime that never died is not blamed on the host.
    assert.equal(results[1].failureClass, 'driver-reported-failure');
    assert.deepEqual(report.failureClasses, { 'runtime-killed-by-host-socket-race': 1, 'driver-reported-failure': 1 });
    assert.equal(report.missions[0].failureClass, 'runtime-killed-by-host-socket-race');
    for (const result of results) assert.ok(FAILURE_CLASSES.includes(result.failureClass), result.failureClass);
    // The Runtime log line is diagnostics: it is kept in children.json and never
    // enters the report body, where a stray log line could be read as a fact.
    const children = JSON.parse(await readFile(path.join(plan.batchRoot, 'children.json'), 'utf8'));
    assert.match(children[0].failureEvidence, /read ENOTCONN/u);
    assert.match(children[0].runtimeLog, /runtime\.log$/u);
    assert.doesNotMatch(JSON.stringify(report), /ENOTCONN/u);
    // Naming the cause buys the Mission nothing: it is still terminal-failing.
    assert.equal(report.rollup.failures, 2);
    assert.equal(report.observed.terminal, 0);
    assert.equal(gateMet, false);
    assert.ok(report.unmet.some((item) => item.startsWith('terminal:')));
  });
});

test('a failure with no retained evidence is left unclassified rather than guessed', async () => {
  await withTempRoot(async (root) => {
    const plan = planLocalCoreBatch({ missions: AFFINE.id }, { now: FIXED_NOW, root });
    const { report, results } = await runLocalCoreBatch(plan, {
      emit: silent, now: () => FIXED_NOW.toISOString(),
      // A child that died before it could retain anything at all.
      invokeMission: async () => ({ exit: { code: 1, signal: null }, stdout: '', stderr: 'killed' }),
    });
    assert.equal(results[0].runRoot, null);
    assert.equal(results[0].failureClass, 'no-evidence');
    assert.equal(results[0].failureEvidence, null);
    assert.deepEqual(report.failureClasses, { 'no-evidence': 1 });
    // Nothing was fabricated into the empty slot.
    assert.equal(report.missions[0].verdict, null);
    assert.equal(report.rollup.failures, 1);
  });
});

test('a Runtime that died of anything other than the spawn race is not called a spawn race', async () => {
  await withTempRoot(async (root) => {
    const otherDeath = '[client-runtime] local api listening on http://127.0.0.1:1\n'
      + 'Error: connect ECONNREFUSED 127.0.0.1:1\n  code: \'ECONNREFUSED\'\n\nNode.js v22.23.2\n';
    const runRoot = path.join(root, 'run');
    await mkdir(path.join(runRoot, 'production-home', 'logs'), { recursive: true });
    await writeFile(path.join(runRoot, 'production-home', 'logs', 'runtime.log'), otherDeath);
    const classified = await classifyFailure({ runRoot, summaryPresent: true });
    assert.equal(classified.failureClass, 'runtime-died-unhandled');
    // An ENOTCONN that never came from a spawn is likewise not the spawn race.
    await writeFile(path.join(runRoot, 'production-home', 'logs', 'runtime.log'),
      'Error: read ENOTCONN\n\nNode.js v22.23.2\n');
    assert.equal((await classifyFailure({ runRoot, summaryPresent: true })).failureClass, 'runtime-died-unhandled');
    // ...and an empty log is no evidence, not a death.
    await writeFile(path.join(runRoot, 'production-home', 'logs', 'runtime.log'), '\n');
    assert.equal((await classifyFailure({ runRoot, summaryPresent: false })).failureClass, 'no-evidence');
  });
});

test('the report names the driver, the launch mode and the set it actually used', async () => {
  await withTempRoot(async (root) => {
    const plan = planLocalCoreBatch({ missions: AFFINE.id }, { now: FIXED_NOW, root });
    const { report } = await runLocalCoreBatch(plan, {
      emit: silent, now: () => FIXED_NOW.toISOString(),
      invokeMission: async (mission) => {
        const runRoot = path.join(plan.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'));
        await mkdir(runRoot, { recursive: true });
        await writeFile(path.join(runRoot, 'summary.json'),
          JSON.stringify(summaryFor({ family: mission.id, verdict: deliveredVerdict(mission.id) })));
        return { exit: { code: 0, signal: null },
          stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: '' };
      },
    });
    assert.equal(report.schemaVersion, LOCAL_CORE_BATCH_SCHEMA_VERSION);
    assert.equal(report.driver, DRIVER_SCRIPT);
    assert.equal(report.missionSet, 'g-local-core');
    assert.equal(report.launchMode, 'production-entry');
    assert.equal(report.generatedAt, FIXED_NOW.toISOString());
    assert.equal(report.observed.fullyCorrect, 1);
  });
});

// A verdict for a Mission frozen as near-optimal that claims the gate's strongest
// signals. `adopted`/`beyondNoise` are false because an adoption there is a finding
// about the frozen set, not a pass: these fixtures test exit behaviour, not headroom.
const nearOptimalVerdict = (family) => ({ ...deliveredVerdict(family), adopted: false, beyondNoise: false });

// The full twelve Missions, all clean exits and delivered verdicts. Used as the
// positive control for the exit-aware roll-up below.
const runFullTwelve = async (root, invokeMission) => {
  const plan = planLocalCoreBatch({}, { now: FIXED_NOW, root });
  assert.equal(plan.full, true);
  return runLocalCoreBatch(plan, { emit: silent, now: () => FIXED_NOW.toISOString(), invokeMission });
};

// The shared body of the contradictory-evidence regressions: every Mission retains a
// success summary, but the FIRST child is given an abnormal exit. The exit is real,
// so the roll-up must not let that retained summary contribute.
const assertAbnormalFirstExit = async (abnormalExit) => {
  await withTempRoot(async (root) => {
    let summaries = new Map();
    const invoke = async (mission, context) => {
      const runRoot = path.join(context.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'));
      await mkdir(runRoot, { recursive: true });
      const verdict = mission.headroom === 'near-optimal'
        ? nearOptimalVerdict(mission.id) : deliveredVerdict(mission.id);
      const summary = summaryFor({ family: mission.id, verdict });
      const bytes = JSON.stringify(summary);
      await writeFile(path.join(runRoot, 'summary.json'), bytes);
      summaries.set(mission.id, bytes);
      const exit = mission.id === G_LOCAL_CORE_MISSIONS[0].id ? abnormalExit : { code: 0, signal: null };
      return { exit, stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: '' };
    };

    const fresh = await runFullTwelve(root, invoke);
    const first = G_LOCAL_CORE_MISSIONS[0];
    // The raw exit and the retained success verdict are preserved on the result and
    // in the report: the anomaly is evidence, not something to overwrite.
    assert.deepEqual({ code: fresh.results[0].exitCode, signal: fresh.results[0].signal },
      { code: abnormalExit.code, signal: abnormalExit.signal });
    assert.equal(fresh.report.missions[0].verdict.outcome, 'delivered');
    assert.equal(fresh.report.missions[0].exitCode, abnormalExit.code);
    // ...but it is excluded from the aggregate, as exactly one conservative failure.
    assert.equal(fresh.gateMet, false, 'an unsuccessful child exit must not pass the gate');
    assert.equal(fresh.report.rollup.failures, 1);
    assert.equal(fresh.report.observed.terminal, 11);
    assert.equal(fresh.report.observed.fullyCorrect, 11);
    assert.equal(fresh.report.observed.resourceReleased, 11);
    assert.equal(fresh.report.rollup.missions, 12);
    assert.ok(fresh.report.unmet.some((item) => item.startsWith('terminal: 11/12')), 'terminal must be unmet');

    // The same batch root, resumed with the same plan identity: nothing re-executes
    // and the identical aggregate is reported from the retained evidence.
    const resumedPlan = planLocalCoreBatch({ resume: fresh.report.batchRoot }, { root });
    let calls = 0;
    const resumed = await runLocalCoreBatch(resumedPlan, { emit: silent, now: () => FIXED_NOW.toISOString(),
      invokeMission: async () => { calls++; throw new Error('resume must not re-execute a settled Mission'); } });
    assert.equal(calls, 0, 'resume never re-executes settled Missions');
    assert.equal(resumed.results.every((result) => result.reused), true);
    assert.equal(resumed.gateMet, false);
    assert.equal(resumed.report.rollup.failures, 1);
    assert.equal(resumed.report.observed.terminal, 11);
    assert.equal(resumed.report.observed.fullyCorrect, 11);
    assert.equal(resumed.report.observed.resourceReleased, 11);
    assert.equal(resumed.report.missions[0].verdict.outcome, 'delivered');
    // The retained summary bytes are untouched by fresh and resume alike.
    for (const mission of G_LOCAL_CORE_MISSIONS) {
      const runRoot = path.join(resumedPlan.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'));
      assert.equal(await readFile(path.join(runRoot, 'summary.json'), 'utf8'), summaries.get(mission.id), mission.id);
    }
  });
};

test('a full twelve with a nonzero child exit and a success summary cannot pass, fresh or resumed', async () => {
  await assertAbnormalFirstExit({ code: 7, signal: null });
});

test('a full twelve with a signalled child exit and a success summary cannot pass, fresh or resumed', async () => {
  await assertAbnormalFirstExit({ code: null, signal: 'SIGTERM' });
});

test('a full twelve with all clean exits still passes', async () => {
  await withTempRoot(async (root) => {
    const { gateMet, report } = await runFullTwelve(root, async (mission, context) => {
      const runRoot = path.join(context.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'));
      await mkdir(runRoot, { recursive: true });
      const verdict = mission.headroom === 'near-optimal'
        ? nearOptimalVerdict(mission.id) : deliveredVerdict(mission.id);
      await writeFile(path.join(runRoot, 'summary.json'),
        JSON.stringify(summaryFor({ family: mission.id, verdict })));
      return { exit: { code: 0, signal: null },
        stdout: `[gpu-agent-e2e] retained artifacts: ${runRoot}\n`, stderr: '' };
    });
    assert.equal(report.rollup.failures, 0);
    assert.equal(gateMet, true, 'the zero-exit positive control must still pass');
    assert.equal(report.observed.families, 6);
  });
});

// ---------------------------------------------------------------------------
// `--plan-only` preview and the exported CLI entry path
// ---------------------------------------------------------------------------
//
// `--plan-only` exists to be read BEFORE a batch spends hours of GPU: missions,
// budgets and output location. So the tests below pin two things at once — that
// the preview describes the resolved plan truthfully, and that it starts nothing.
// The execution port is a counter that throws, which makes "never executed,
// never created a batch root" a failing assertion rather than a hope.

// The preview is pure over the plain object the planner returned; asserting on the
// whole object at once also pins the exact frozen schema and field order.
const previewOf = (options, root = os.tmpdir()) => describeLocalCoreBatchPlan(planLocalCoreBatch(options, { now: FIXED_NOW, root }));

// A CLI run with recording ports. `runs` counts dispatcher calls; `log`/`error`
// collect lines so ordering and content can be asserted without a shell.
const runCli = async (argv, { runBatch } = {}) => {
  const lines = [];
  const errors = [];
  const calls = [];
  const code = await runBatchCli(argv, {
    log: (line) => lines.push(String(line)),
    error: (line) => errors.push(String(line)),
    runBatch: runBatch || (async (plan) => { calls.push(plan); throw new Error('preview must not execute'); }),
  });
  return { code, lines, errors, calls };
};

// The frozen preview schema, spelled out field by field so a silently added or
// dropped field fails here instead of shipping.
const PREVIEW_FIELDS = Object.freeze([
  'schemaVersion', 'mode', 'executionStarted', 'executionOrder', 'missions', 'total', 'fullGate',
  'batchRoot', 'runsDir', 'resumeRequested', 'resumeValidated', 'runtimeOverride',
  'runtimeSource', 'perMissionBudgetMs', 'serialMissionBudgetSumMs', 'thresholds',
]);

test('the preview describes the full default plan without executing it', async () => {
  await withTempRoot(async (root) => {
    const plan = planLocalCoreBatch({}, { now: FIXED_NOW, root });
    const preview = describeLocalCoreBatchPlan(plan);
    assert.deepEqual(Object.keys(preview), PREVIEW_FIELDS);
    assert.equal(preview.schemaVersion, 'operator-studio.g-local-core-plan/v1');
    assert.equal(preview.mode, 'plan-only');
    assert.equal(preview.executionStarted, false);
    assert.equal(preview.executionOrder, 'serial');
    assert.equal(preview.total, 12);
    assert.equal(preview.fullGate, true);
    // Missions are reduced to their identity pair, in the frozen matrix order.
    assert.deepEqual(preview.missions, G_LOCAL_CORE_MISSIONS.map((mission) => ({ id: mission.id, family: mission.family })));
    for (const mission of preview.missions) assert.deepEqual(Object.keys(mission), ['id', 'family']);
    assert.equal(preview.batchRoot, plan.batchRoot);
    assert.equal(preview.runsDir, path.join(plan.batchRoot, 'runs'));
    assert.equal(preview.resumeRequested, false);
    // Not validated: validation reads the ledger, which is execution's job.
    assert.equal(preview.resumeValidated, false);
    assert.equal(preview.runtimeOverride, null);
    assert.equal(preview.runtimeSource, 'driver-default-or-environment');
    assert.equal(preview.perMissionBudgetMs, MISSION_BUDGET_BOUNDS.max);
    // The budget sum, NOT an estimated wall time and NOT a deadline.
    assert.equal(preview.serialMissionBudgetSumMs, 12 * MISSION_BUDGET_BOUNDS.max);
    assert.deepEqual(preview.thresholds, plan.thresholds);
    // A preview never claims a gate result it did not measure.
    assert.equal('gateMet' in preview, false);
    assert.equal(JSON.stringify(preview).includes('gateMet'), false);
  });
});

test('a subset preview keeps order, scales budgets and never claims the gate', async () => {
  await withTempRoot(async (root) => {
    // Deliberately reverse of the frozen matrix order: the preview must preserve
    // the requested order, not re-sort it into the canonical twelve.
    const missions = `${OTHER_FAMILY.id},${AFFINE.id}`;
    const preview = previewOf({ missions, budgetMs: '60000' }, root);
    assert.deepEqual(preview.missions.map((mission) => mission.id), [OTHER_FAMILY.id, AFFINE.id]);
    assert.equal(preview.total, 2);
    assert.equal(preview.fullGate, false, 'a subset preview is explicitly not the gate');
    assert.equal(preview.perMissionBudgetMs, 60000);
    assert.equal(preview.serialMissionBudgetSumMs, 120000);
    assert.deepEqual(preview.thresholds, { terminal: 2, resourceReleased: 2, fullyCorrect: 2, beyondNoise: 1, families: 2 });
  });
});

test('a preview reports the resolved batch-root path and a runtime override truthfully', async () => {
  await withTempRoot(async (root) => {
    const child = path.join(root, 'not-created-yet');
    // The batch root is a NONEXISTENT child: the preview must resolve it without
    // creating it, so the parent is the temp directory itself.
    const preview = previewOf({ batchRoot: child, runtime: 'claude-code' }, root);
    assert.equal(preview.batchRoot, child);
    assert.equal(preview.runsDir, path.join(child, 'runs'));
    assert.equal(preview.runtimeOverride, 'claude-code');
    assert.equal(preview.runtimeSource, 'cli');
    assert.equal(existsSync(child), false, 'a preview must not create the batch root');
  });
});

test('--resume is reported as requested but never as validated', async () => {
  await withTempRoot(async (root) => {
    const preview = previewOf({ resume: path.join(root, 'evidence') }, root);
    assert.equal(preview.resumeRequested, true);
    assert.equal(preview.resumeValidated, false);
  });
});

test('the resume-over-batch-root precedence stays in the preview', async () => {
  await withTempRoot(async (root) => {
    const resumeRoot = path.join(root, 'resume-wins');
    const batchRoot = path.join(root, 'batch-loses');
    // Planning resolves `--resume` first; the preview must not reinterpret that.
    const preview = previewOf({ resume: resumeRoot, batchRoot }, root);
    assert.equal(preview.batchRoot, resumeRoot);
    assert.equal(preview.resumeRequested, true);
  });
});

test('--plan-only prints exactly the frozen JSON preview and returns 0 without executing', async () => {
  await withTempRoot(async (root) => {
    const child = path.join(root, 'plan-only-root');
    const { code, lines, errors, calls } = await runCli(
      ['--plan-only', '--missions=' + AFFINE.id, '--budget-ms=60000', '--batch-root=' + child]);
    assert.equal(code, 0);
    assert.deepEqual(errors, []);
    assert.equal(calls.length, 0, 'the preview must not invoke the dispatcher');
    assert.equal(lines.length, 1, 'the preview prints one JSON document');
    const printed = JSON.parse(lines[0]);
    const expected = previewOf({ missions: AFFINE.id, budgetMs: '60000', batchRoot: child }, root);
    assert.deepEqual(printed, expected);
    // The log line is the frozen 2-space JSON, byte for byte.
    assert.equal(lines[0], JSON.stringify(expected, null, 2));
    assert.equal(existsSync(child), false, 'preview must leave the child batch root absent');
  });
});

test('--plan-only is accepted only as a bare boolean; duplicates and values are refused', () => {
  assert.deepEqual(parseBatchArguments(['--plan-only']), {
    missions: null, resume: null, budgetMs: null, runtime: null, batchRoot: null, now: null, planOnly: true,
  });
  // Absent: the parse result is exactly the old one, with no `planOnly` key at all.
  const absent = parseBatchArguments([]);
  assert.equal('planOnly' in absent, false);
  assert.deepEqual(absent, { missions: null, resume: null, budgetMs: null, runtime: null, batchRoot: null, now: null });
  assert.deepEqual(parseBatchArguments(['--missions=' + AFFINE.id]), {
    missions: AFFINE.id, resume: null, budgetMs: null, runtime: null, batchRoot: null, now: null,
  });
  // A value — including an empty one — is a different argument, not a boolean.
  for (const raw of ['--plan-only=true', '--plan-only=1', '--plan-only=']) {
    assert.throws(() => parseBatchArguments([raw]), /--plan-only takes no value/u, raw);
  }
  // Repeating the bare flag is repetition: the second occurrence is refused.
  assert.throws(() => parseBatchArguments(['--plan-only', '--plan-only']),
    /--plan-only may not be repeated/u);
});

test('an invalid plan-only invocation fails before planning or execution', async () => {
  await withTempRoot(async (root) => {
    const child = path.join(root, 'never-made');
    for (const argv of [['--plan-only=yes'], ['--plan-only', '--plan-only'],
      ['--plan-only', '--missions=not-a-mission'], ['--plan-only', '--budget-ms=1'],
      ['--plan-only', '--missions=' + AFFINE.id + ',' + AFFINE.id]]) {
      const { code, lines, errors, calls } = await runCli([...argv, '--batch-root=' + child]);
      assert.equal(code, 1, argv.join(' '));
      assert.equal(calls.length, 0, `${argv.join(' ')}: no execution`);
      assert.equal(lines.length, 0, `${argv.join(' ')}: nothing printed to stdout`);
      // The error is followed by the usage block, in that order.
      assert.ok(errors.length >= 2, argv.join(' '));
      assert.equal(errors[1], usageText, `${argv.join(' ')}: usage follows the error`);
    }
    assert.equal(existsSync(child), false);
  });
});

test('--help prints usage and starts nothing', async () => {
  const { code, lines, errors, calls } = await runCli(['--help']);
  assert.equal(code, 0);
  assert.deepEqual(errors, []);
  assert.equal(calls.length, 0);
  assert.equal(lines.length, 1);
  assert.equal(lines[0], usageText);
});

test('the CLI preserves help ordering and resume path precedence in preview', async () => {
  for (const argv of [['--help', '--plan-only=yes'], ['--plan-only', '--help']]) {
    const result = await runCli(argv);
    assert.equal(result.code, 0);
    assert.deepEqual(result.lines, [usageText]);
    assert.equal(result.calls.length, 0);
  }
  const invalidBeforeHelp = await runCli(['--plan-only=yes', '--help']);
  assert.equal(invalidBeforeHelp.code, 1);
  assert.equal(invalidBeforeHelp.calls.length, 0);
  await withTempRoot(async (root) => {
    const resumeRoot = path.join(root, 'resume');
    const ignoredRoot = path.join(root, 'new');
    const result = await runCli(['--plan-only', '--resume=' + resumeRoot, '--batch-root=' + ignoredRoot]);
    assert.equal(result.code, 0);
    assert.equal(result.calls.length, 0);
    const preview = JSON.parse(result.lines[0]);
    assert.equal(preview.batchRoot, resumeRoot);
    assert.equal(preview.resumeRequested, true);
    assert.equal(preview.resumeValidated, false);
    assert.equal(existsSync(resumeRoot), false);
    assert.equal(existsSync(ignoredRoot), false);
  });
});

test('with no flag the CLI still executes exactly once and keeps the old report lines', async () => {
  await withTempRoot(async (root) => {
    const plan = planLocalCoreBatch({ missions: AFFINE.id, batchRoot: path.join(root, 'b') });
    const report = { observed: { terminal: 1 }, thresholds: plan.thresholds, unmet: ['terminal: 0/1'],
      headroomViolations: [], failureClasses: {} };
    let recorded = [];
    const withRecorder = (gateMet) => async (given) => {
      recorded.push(given);
      return { report, results: [], gateMet };
    };
    const okRun = await runCli(['--missions=' + AFFINE.id, '--batch-root=' + plan.batchRoot], { runBatch: withRecorder(false) });
    assert.equal(recorded.length, 1, 'normal execution calls the dispatcher exactly once');
    assert.equal(okRun.code, 1, 'a subset smoke exits non-zero even when it delivered');
    assert.equal(okRun.lines.length, 2);
    const summary = JSON.parse(okRun.lines[0]);
    assert.equal(summary.batchRoot, plan.batchRoot);
    assert.equal(summary.fullGate, false);
    assert.equal(summary.gateMet, false);
    assert.deepEqual(summary.thresholds, plan.thresholds);
    assert.deepEqual(summary.unmet, report.unmet);
    assert.equal(okRun.lines[1], `[g-local-core-batch] report: ${path.join(plan.batchRoot, 'g-local-core-batch.json')}`);
    // The gate exit mapping is preserved: true -> 0, false -> 1.
    recorded = [];
    const passRun = await runCli(['--missions=' + AFFINE.id, '--batch-root=' + plan.batchRoot], { runBatch: withRecorder(true) });
    assert.equal(recorded.length, 1);
    assert.equal(passRun.code, 0);
    assert.deepEqual(recorded[0], plan, 'the dispatcher receives the resolved plan');
  });
});

test('a throwing dispatcher is reported as a batch failure without a report line', async () => {
  await withTempRoot(async (root) => {
    const child = path.join(root, 'throw-root');
    let executionCalls = 0;
    const { code, lines, errors } = await runCli(
      ['--missions=' + AFFINE.id, '--batch-root=' + child],
      { runBatch: async () => { executionCalls += 1; throw new Error('G_LOCAL_BATCH_BUSY'); } });
    assert.equal(code, 1);
    assert.equal(executionCalls, 1);
    assert.deepEqual(lines, []);
    assert.deepEqual(errors, ['batch failed: G_LOCAL_BATCH_BUSY']);
    assert.equal(existsSync(child), false);
  });
});

test('the preview never touches the real dispatcher port boundary', async () => {
  await withTempRoot(async (root) => {
    // Always replace the execution port: a broken early return must fail this
    // test without starting a real GPU/provider batch.
    const child = path.join(root, 'default-port-root');
    const lines = [];
    let executionCalls = 0;
    const code = await runBatchCli(['--plan-only', '--batch-root=' + child], {
      log: (line) => lines.push(String(line)), error: silent,
      runBatch: async () => { executionCalls += 1; throw new Error('preview must not execute'); },
    });
    assert.equal(code, 0);
    assert.equal(executionCalls, 0);
    assert.equal(JSON.parse(lines[0]).batchRoot, child);
    assert.equal(existsSync(child), false);
  });
});
