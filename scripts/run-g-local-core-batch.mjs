// Batch entry point for the G-LOCAL-CORE gate
// (`.dev_plan/Acagemm_Iteration_Plan_v1.md` §15.2/§15.4).
//
// This tool is a batch entry point only. It defines no second driver, scheduler,
// provider, Gate, matrix or verdict rule:
//
//   * every Mission runs the unchanged driver
//     `scripts/e2e-shared-gpu-agent-iteration.mjs` as a child process, in
//     `E2E_GPU_MISSION_SET=g-local-core` + `E2E_GPU_LAUNCH_MODE=production-entry`;
//   * each Mission's verdict is the driver's own §15.2 verdict, read verbatim out
//     of the `summary.json` that child retained;
//   * the roll-up is the unchanged pure `summarizeLocalCoreBatch` from
//     `scripts/local-core-acceptance.mjs`.
//
// Importing this module has no side effects: no spawn, no file write, no provider,
// GPU or model call. Only the CLI executes a batch, and `runLocalCoreBatch` accepts
// an injected invocation port so the whole batch path is exercisable without a GPU.
//
// One child per Mission, strictly serial. The local GPU is a single resource, so
// parallel children would measure each other; a Mission that crashes its Runtime
// must not take the other eleven with it; and a batch is hours long, so `--resume`
// has to be able to continue from the last Mission that really settled instead of
// re-spending the GPU on the ones that already did.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  G_LOCAL_CORE_MISSIONS, G_LOCAL_CORE_MISSION_COUNT, localCoreMissionForEntry,
} from './g-local-core-missions.mjs';
import { summarizeLocalCoreBatch } from './local-core-acceptance.mjs';
import { recoveryEvidence, recoveryResultFields, withBatchRecovery } from './g-local-core-recovery.mjs';

export const LOCAL_CORE_BATCH_SCHEMA_VERSION = 'operator-studio.g-local-core-batch/v1';
export const DRIVER_SCRIPT = 'scripts/e2e-shared-gpu-agent-iteration.mjs';
// The driver's own frozen bound for a Mission budget; this tool may tighten it but
// never widen it.
export const MISSION_BUDGET_BOUNDS = Object.freeze({ min: 30_000, max: 30 * 60_000 });
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const usage = () => `Usage:
  node scripts/run-g-local-core-batch.mjs [options]

Options:
  --missions=<id,id,...>   frozen Mission ids to run (default: all ${G_LOCAL_CORE_MISSION_COUNT})
  --resume=<batchRoot>     reuse Missions already settled under <batchRoot>/runs
  --budget-ms=<n>          per-Mission budget in ms (${MISSION_BUDGET_BOUNDS.min}..${MISSION_BUDGET_BOUNDS.max})
  --runtime=<name>         provider runtime for every child (default: the driver's own)
  --batch-root=<dir>       evidence directory for a new batch
  --plan-only              print the resolved plan as JSON and exit without executing
  --help

Frozen Mission ids:
  ${G_LOCAL_CORE_MISSIONS.map((mission) => mission.id).join('  ')}
`;

// Argument handling is pure: an unknown, malformed or duplicated Mission id throws
// here, before anything is spawned.
//
// The five supported value flags are exactly `missions`, `resume`, `budget-ms`,
// `runtime` and `batch-root`. Each one takes its value through a mandatory `=`,
// and that value's trimmed form must be non-empty. Repeating the same flag is
// rejected even when the two values are identical, because the second occurrence
// would otherwise silently win and spend GPU runs on an argument nobody typed.
// The value itself is stored untrimmed and verbatim (an embedded `=` survives):
// `--missions=a` and `--missions=a=b` are the same flag, different values.
//
// `--plan-only` is a boolean, not a sixth value flag: it takes no `=` and carries
// no value, so `--plan-only=true` — and an empty `--plan-only=` — are refused
// rather than guessed at. It may appear at most once. When it is absent the parse
// result is byte-for-byte the old one; `planOnly` is added only on presence.
const VALUE_FLAGS = Object.freeze({
  missions: 'missions', resume: 'resume', 'budget-ms': 'budgetMs',
  runtime: 'runtime', 'batch-root': 'batchRoot',
});

export const parseBatchArguments = (argv = []) => {
  const options = {
    missions: null, resume: null, budgetMs: null, runtime: null,
    batchRoot: null, now: null,
  };
  const seen = new Set();
  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') return { help: true };
    // `--plan-only` and `--plan-only=<anything>` are handled here so that a value
    // given to a boolean flag is reported as exactly that, not as an unrecognised
    // argument and not as a silently ignored value.
    if (/^--plan-only(?:=|$)/u.test(raw)) {
      assert.ok(raw === '--plan-only', '--plan-only takes no value: pass --plan-only with no `=`');
      assert.ok(!seen.has('plan-only'), '--plan-only may not be repeated in one invocation');
      seen.add('plan-only');
      options.planOnly = true;
      continue;
    }
    const match = /^--([a-z-]+)(?:=(.*))?$/u.exec(raw);
    assert.ok(match, `Unrecognised argument: ${raw}`);
    const [, name, value] = match;
    const key = Object.prototype.hasOwnProperty.call(VALUE_FLAGS, name) ? VALUE_FLAGS[name] : null;
    if (key === null) throw new Error(`Unrecognised argument: ${raw}`);
    assert.ok(value !== undefined, `--${name} requires a value: pass --${name}=<value>`);
    assert.ok(value.trim().length > 0, `--${name} requires a non-blank value: pass --${name}=<value>`);
    assert.ok(!seen.has(name), `--${name} may not be repeated in one invocation`);
    seen.add(name);
    options[key] = value;
  }
  return options;
};

// Pure planning: which frozen Missions this batch dispatches, where it keeps its
// evidence, and which §15.2 thresholds apply to the set actually requested.
export const planLocalCoreBatch = (options = {}, { now = new Date(), root = projectRoot } = {}) => {
  // Absent means "the frozen twelve". An explicitly empty value is a different
  // thing and is an error: `--missions=` silently expanding to the full set would
  // spend twelve GPU runs on a typo.
  const requested = options.missions === null || options.missions === undefined
    ? G_LOCAL_CORE_MISSIONS.map((mission) => mission.id).join(',') : String(options.missions);
  const requestedIds = requested.split(',').map((item) => item.trim()).filter(Boolean);
  assert.ok(requestedIds.length > 0, 'a batch must name at least one Mission (an explicitly empty list is not the default set)');
  const missions = requestedIds.map((id) => {
    const mission = localCoreMissionForEntry(id);
    // An unknown or misspelled id is an error, never a silently different Mission.
    assert.ok(mission, `Unknown G-LOCAL-CORE Mission: ${id} (frozen ids: ${G_LOCAL_CORE_MISSIONS.map((item) => item.id).join(', ')})`);
    return mission;
  });
  assert.equal(new Set(missions.map((mission) => mission.id)).size, missions.length,
    'a Mission may not be dispatched twice in one batch');

  const budgetMs = options.budgetMs === null || options.budgetMs === undefined
    ? MISSION_BUDGET_BOUNDS.max : Number(options.budgetMs);
  assert.ok(Number.isInteger(budgetMs) && budgetMs >= MISSION_BUDGET_BOUNDS.min && budgetMs <= MISSION_BUDGET_BOUNDS.max,
    `--budget-ms must be an integer inside ${MISSION_BUDGET_BOUNDS.min}..${MISSION_BUDGET_BOUNDS.max} (the driver's own frozen bound)`);
  const runtime = options.runtime === null || options.runtime === undefined ? null : String(options.runtime).trim();
  assert.ok(runtime === null || runtime.length > 0, '--runtime must not be blank when given');

  // The same rule for the batch root: an empty `--batch-root=` must not resolve to
  // the repository root (or the process cwd) and scatter evidence there.
  const givenRoot = [options.resume, options.batchRoot]
    .find((value) => value !== null && value !== undefined);
  if (givenRoot !== undefined) assert.ok(String(givenRoot).trim().length > 0, '--resume/--batch-root must not be blank when given');
  const batchRoot = givenRoot !== undefined
    ? path.resolve(String(givenRoot))
    : path.join(root, '.operator-studio-local', `g-local-core-batch-${now.toISOString().replace(/[:.]/gu, '-')}`);
  // A subset run is a legitimate smoke, but it is not the gate: the report says
  // which of the two it is instead of quietly comparing against 12.
  const full = missions.length === G_LOCAL_CORE_MISSION_COUNT
    && G_LOCAL_CORE_MISSIONS.every((mission) => requestedIds.includes(mission.id));
  const total = missions.length;
  return {
    schemaVersion: LOCAL_CORE_BATCH_SCHEMA_VERSION,
    missions, batchRoot, runsDir: path.join(batchRoot, 'runs'), resume: Boolean(options.resume), root,
    budgetMs, runtime, full, total,
    thresholds: {
      // §15.2 item 1: every Mission reaches an explainable terminal outcome and
      // confirms its resource release.
      terminal: total,
      resourceReleased: total,
      // §15.2 item 4: at least 11 of 12 deliver a fully-correct new Candidate
      // without hand-fixing code.
      fullyCorrect: Math.ceil(total * (11 / 12)),
      // §15.2 item 6: at least 3 Missions improve beyond the frozen noise rule.
      beyondNoise: Math.ceil(total * (3 / 12)),
      // §15.2 item 3: every operator family in the requested set is covered.
      families: new Set(missions.map((mission) => mission.family)).size,
    },
  };
};

// Pure preview projection of a resolved plan. It answers "what would this batch
// do?" and nothing else: no I/O, no environment read, no clock, no spawn. Every
// field comes from the plan the untouched planner produced, so a preview cannot
// disagree with what execution would resolve.
//
// Three of its fields are deliberately conservative rather than helpful:
// `resumeValidated` is always false (validating a resume reads the ledger, which
// is I/O and happens at execution), `runtime` is reported as unknown unless the
// operator overrode it (the driver's own default is read from the environment at
// dispatch time and is not guessed here), and `gateMet` is simply absent — a
// preview never claims a gate result it did not measure.
//
// `serialMissionBudgetSumMs` is the sum of the per-Mission budgets. It is not an
// estimated wall time and not a strict total deadline: a Mission normally finishes
// well inside its budget, a resume is not discounted for Missions it would reuse,
// and this number is a ceiling on budget, never a promise of runtime.
export const describeLocalCoreBatchPlan = (plan) => ({
  schemaVersion: 'operator-studio.g-local-core-plan/v1',
  mode: 'plan-only',
  executionStarted: false,
  executionOrder: 'serial',
  missions: plan.missions.map(({ id, family }) => ({ id, family })),
  total: plan.total,
  fullGate: plan.full,
  batchRoot: plan.batchRoot,
  runsDir: plan.runsDir,
  resumeRequested: plan.resume,
  resumeValidated: false,
  runtimeOverride: plan.runtime,
  runtimeSource: plan.runtime === null ? 'driver-default-or-environment' : 'cli',
  perMissionBudgetMs: plan.budgetMs,
  serialMissionBudgetSumMs: plan.total * plan.budgetMs,
  thresholds: plan.thresholds,
});

// A child's single `[gpu-agent-e2e] retained artifacts: <path>` line is the only
// way this tool learns where that child put its evidence; it never guesses a run
// directory and never scans for the newest one.
export const retainedRootFromStdout = (stdout) => {
  const matches = [...String(stdout ?? '').matchAll(/^\[gpu-agent-e2e\] retained artifacts: (.+)$/gmu)];
  assert.equal(matches.length, 1, `expected exactly one retained-artifacts line, saw ${matches.length}`);
  return matches[0][1].trim();
};

// Why a Mission did not settle, as a closed set of REPORTING classes. Classifying
// a failure decides nothing: it retries nothing, relaxes no threshold, changes no
// verdict and is never counted as a pass. Its only job is that a Mission killed by
// a host-level process-creation race must not read the same as a Mission where the
// product itself failed.
//
// On this host the detached Runtime process can die on an unhandled
// `read ENOTCONN` raised on a child_process socket inside `execFile` — the error is
// emitted on a socket nobody holds, so it bypasses every try/catch, kills the
// Runtime outright and leaves the driver with a bare `fetch failed`. That
// signature is specific enough to name, and naming it is the whole difference
// between "this machine flaked" and "this product is broken".
export const FAILURE_CLASSES = Object.freeze([
  'runtime-killed-by-host-socket-race',
  'runtime-died-unhandled',
  'driver-reported-failure',
  'no-evidence',
]);

// Node prints this banner only when a process dies on an unhandled error or
// rejection, so it is a death marker rather than ordinary log noise.
const RUNTIME_DIED = /^Node\.js v\d+\./mu;
const HOST_SOCKET_RACE_ERROR = /^Error: read ENOTCONN\s*$/mu;
const HOST_SOCKET_RACE_FRAME = /at createSocket \(node:internal\/child_process/u;
const RUNTIME_LOG = path.join('production-home', 'logs', 'runtime.log');

const matchedLine = (text, pattern) => (text.match(pattern) || [null])[0];

// Only the Mission's own retained Runtime log is read, and an empty log is not
// evidence of anything. The production entry redirects the Runtime's stdio into
// `production-home/logs/runtime.log`; the top-level `runtime.log` is read second
// only so a future layout cannot silently degrade this to "no evidence".
const runtimeLogFor = async (runRoot) => {
  if (!runRoot) return { text: null, path: null };
  for (const relative of [RUNTIME_LOG, 'runtime.log']) {
    const candidate = path.join(runRoot, relative);
    try {
      const text = await readFile(candidate, 'utf8');
      if (text.trim()) return { text, path: candidate };
    } catch { /* an absent log proves nothing */ }
  }
  return { text: null, path: null };
};

export const classifyFailure = async ({ runRoot = null, summaryPresent = false } = {}) => {
  const log = await runtimeLogFor(runRoot);
  const text = log.text ?? '';
  if (RUNTIME_DIED.test(text)) {
    const hostRace = HOST_SOCKET_RACE_ERROR.test(text) && HOST_SOCKET_RACE_FRAME.test(text);
    return {
      failureClass: hostRace ? 'runtime-killed-by-host-socket-race' : 'runtime-died-unhandled',
      evidence: matchedLine(text, hostRace ? HOST_SOCKET_RACE_ERROR : RUNTIME_DIED),
      runtimeLog: log.path,
    };
  }
  // The Runtime stayed up: whatever failed is the driver's or the product's own.
  return {
    failureClass: summaryPresent ? 'driver-reported-failure' : 'no-evidence',
    evidence: null,
    runtimeLog: log.path,
  };
};

const resultOf = async ({ mission, runRoot, summary, exit, reused, stdout, stderr }) => {
  const stable = recoveryResultFields(summary, exit.code);
  const { failure } = stable;
  const classified = failure ? await classifyFailure({ runRoot, summaryPresent: Boolean(summary) }) : null;
  return {
    missionId: mission.id, family: mission.family, headroom: mission.headroom,
    exitCode: exit.code, signal: exit.signal ?? null, runRoot, reused,
    ...stable,
    failureClass: classified?.failureClass ?? null,
    failureEvidence: classified?.evidence ?? null,
    runtimeLog: classified?.runtimeLog ?? null,
    stderrTail: failure ? String(stderr ?? '').slice(-2000) : null,
    stdoutLineCount: String(stdout ?? '').split('\n').filter(Boolean).length,
  };
};

// The batch itself. `ports.invokeMission` is the whole child-process boundary and
// is injectable, so the batch path is exercisable with no GPU and no spawn.
export const runLocalCoreBatch = async (plan, ports = {}) => {
  assert.ok(plan && Array.isArray(plan.missions) && plan.missions.length > 0, 'runLocalCoreBatch needs a planned batch');
  return withBatchRecovery(plan, DRIVER_SCRIPT, recovery => runBatchLocked(recovery.plan, ports, recovery));
};

const runBatchLocked = async (plan, ports, recovery) => {
  const emit = typeof ports.emit === 'function' ? ports.emit : (line) => console.log(line);
  const now = typeof ports.now === 'function' ? ports.now : (() => new Date().toISOString());
  const invokeMission = ports.invokeMission || (async (mission, context) => {
    const runDirectory = path.join(context.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'));
    await mkdir(runDirectory, { recursive: true });
    const childEnvironment = {
      ...process.env,
      // The official production entry, the G-LOCAL-CORE Mission set, and exactly one
      // Mission per child. Nothing else about the driver changes.
      E2E_GPU_LAUNCH_MODE: 'production-entry',
      E2E_GPU_MISSION_SET: 'g-local-core',
      E2E_GPU_FAMILIES: mission.id,
      E2E_GPU_TIMEOUT_MS: String(context.budgetMs),
      E2E_GPU_ARTIFACT_DIR: runDirectory,
      ...(context.runtime ? { E2E_AGENT_RUNTIME: context.runtime } : {}),
    };
    // A child must never inherit a study condition: the two Mission sets are
    // mutually exclusive in the driver, and a batch is not a study run. Deleted
    // rather than blanked — an empty value is an *explicit unknown* condition
    // there, which the driver refuses before it spawns anything.
    delete childEnvironment.E2E_EXPERIENCE_CONDITION;
    delete childEnvironment.E2E_KERNEL_WIKI_SNAPSHOT;
    delete childEnvironment.E2E_GPU_CANDIDATE_TASKS;
    const child = spawn(process.execPath, [DRIVER_SCRIPT], {
      cwd: context.root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: childEnvironment,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; process.stdout.write(`[${mission.id}] ${chunk}`); });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const exit = await new Promise((resolve, reject) => {
      child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal }));
    });
    return { exit, stdout, stderr };
  });

  const results = [];

  for (const mission of plan.missions) {
    const reuse = recovery.reused.get(mission.id);
    if (reuse) {
      emit(`[g-local-core-batch] ${mission.id}: reusing settled evidence at ${reuse.runRoot}`);
      results.push({ ...reuse, reused: true });
    } else {
      await recovery.start(mission);
      emit(`[g-local-core-batch] ${mission.id}: dispatching (budget ${plan.budgetMs}ms)`);
      const invoked = await invokeMission(mission, plan);
      const { exit, stdout } = invoked;
      // The run root comes from the child's own line. A child that never printed
      // one is a failed Mission, not a reason to look for a directory nearby.
      let runRoot = null;
      let stderr = invoked.stderr;
      try { runRoot = retainedRootFromStdout(stdout); }
      catch (error) {
        if (/^\[gpu-agent-e2e\] retained artifacts:/mu.test(String(stdout ?? '')) || exit?.code === 0)
          throw Object.assign(new Error(`Untrustworthy retained evidence: ${error.message}`), { code: 'G_LOCAL_RESUME_INVALID' });
        stderr = `${stderr ?? ''}\n${error.message}`;
      }
      const evidence = await recoveryEvidence(plan, mission, runRoot, exit);
      const result = await resultOf({ mission, runRoot, summary: evidence.summary, exit, reused: false, stdout, stderr });
      await recovery.settle(mission, result, evidence);
      // The cause is printed where a human reads the batch: a host flake and a
      // product failure must not scroll past looking identical.
      emit(`[g-local-core-batch] ${mission.id}: exit=${result.exitCode} outcome=${result.attemptOutcome} verdict=${result.verdict?.outcome ?? 'none'}`
        + (result.failureClass ? ` cause=${result.failureClass}` : ''));
      results.push(result);
    }
  }

  // A retained verdict is only evidence of a delivered Mission when the child that
  // retained it actually exited cleanly. A summary can be written before the child
  // dies (a killed Runtime, a nonzero exit, a termination signal), and reading that
  // verdict straight into the roll-up would let one anomalous child contribute a
  // fully-correct, adopting, noise-beating Mission to the aggregate and mask its own
  // failed exit. So the projection here is exit-aware: a verdict is passed through
  // only for exit code 0 with no signal; every other result takes the conservative
  // failure shape and says why. Nothing else changes — `result`, its raw summary and
  // the recovery ledger keep their original exit, failure and verdict verbatim for
  // diagnostics; only the aggregate input is projected.
  const rollup = summarizeLocalCoreBatch(results.map((result) => {
    const successfulExit = result.exitCode === 0 && result.signal == null;
    if (successfulExit && result.verdict) return { ...result.verdict, family: result.family };
    // A Mission that never settled has no verdict, and a Mission whose child exited
    // unsuccessfully does not get to keep one here. Either way it is an aggregate
    // failure with every success, adoption, gain and release flag false, and the
    // family preserved; the reason distinguishes the two cases and is never filled in
    // from a neighbouring Mission.
    return { outcome: 'failure', family: result.family, newCandidateFullyCorrect: false, adopted: false,
      beyondNoise: false, stopConfirmed: false,
      reasons: [successfulExit ? 'no_local_core_verdict' : 'child_exit_unsuccessful'] };
  }));
  const observed = {
    terminal: rollup.terminal,
    resourceReleased: rollup.resourceReleased,
    fullyCorrect: rollup.fullyCorrect,
    beyondNoise: rollup.beyondNoise,
    families: rollup.familiesWithFullyCorrectCandidate.length,
  };
  const unmet = Object.entries(plan.thresholds)
    .filter(([key, required]) => observed[key] < required)
    .map(([key, required]) => `${key}: ${observed[key]}/${required}`);
  // The two specifications frozen as `near-optimal` are the "no gain is the correct
  // answer" cases: an adoption there means the baseline was not near-optimal, which
  // is a real finding about the frozen set rather than a pass.
  const headroomViolations = results
    .filter((result) => result.headroom === 'near-optimal' && result.verdict?.adopted)
    .map((result) => `${result.missionId}: adopted although its baseline was frozen as near-optimal`);
  const gateMet = plan.full && unmet.length === 0 && headroomViolations.length === 0;
  // How many Missions were lost to what. Reported next to the gate result, never
  // folded into it: a host flake still costs the Mission and still fails the gate.
  const failureClasses = results.reduce((counts, result) => {
    if (result.failureClass) counts[result.failureClass] = (counts[result.failureClass] || 0) + 1;
    return counts;
  }, {});

  const report = {
    schemaVersion: LOCAL_CORE_BATCH_SCHEMA_VERSION,
    generatedAt: now(),
    batchRoot: plan.batchRoot, driver: DRIVER_SCRIPT, missionSet: 'g-local-core',
    launchMode: 'production-entry', providerRuntime: plan.runtime,
    perMissionBudgetMs: plan.budgetMs,
    requested: plan.missions.map((mission) => mission.id),
    fullGate: plan.full,
    thresholds: plan.thresholds, observed, gateMet, unmet, headroomViolations, failureClasses, rollup,
    nearOptimal: results.filter((result) => result.headroom === 'near-optimal')
      .map((result) => ({ missionId: result.missionId, outcome: result.verdict?.outcome ?? null,
        adopted: result.verdict?.adopted ?? null, improvement: result.verdict?.bestImprovement ?? null })),
    // Every Mission's own verdict and identity, verbatim. A Mission that never
    // settled carries its failure instead of a substituted verdict.
    missions: results.map((result) => ({
      missionId: result.missionId, family: result.family, headroom: result.headroom,
      exitCode: result.exitCode, signal: result.signal, runRoot: result.runRoot, reused: result.reused,
      attemptOutcome: result.attemptOutcome, fullSuccess: result.fullSuccess, failure: result.failure,
      // The class is a closed token and belongs in the report; the log line it was
      // read from is diagnostics and stays in children.json.
      failureClass: result.failureClass,
      observedTarget: result.observedTarget, verdict: result.verdict,
    })),
    // A subset run is a smoke, not the gate: stated, never implied.
    note: plan.full
      ? `the full ${G_LOCAL_CORE_MISSION_COUNT}-Mission G-LOCAL-CORE gate`
      : `a ${plan.total}-Mission subset; the §15.2 gate is defined over all ${G_LOCAL_CORE_MISSION_COUNT} frozen Missions`,
  };
  await writeFile(path.join(plan.batchRoot, 'g-local-core-batch.json'), JSON.stringify(report, null, 2));
  // Child diagnostics are kept out of the report body so a stray log line can
  // never enter a summary.
  await writeFile(path.join(plan.batchRoot, 'children.json'), JSON.stringify(results.map((result) => ({
    missionId: result.missionId, exitCode: result.exitCode, signal: result.signal,
    runRoot: result.runRoot, failure: result.failure, failureClass: result.failureClass,
    failureEvidence: result.failureEvidence, runtimeLog: result.runtimeLog, stderrTail: result.stderrTail,
  })), null, 2));
  return { report, results, gateMet, exitCode: gateMet ? 0 : 1 };
};

// The CLI itself, as an exported function of its argv so the whole entry path —
// parsing, help, planning, preview, execution, reporting and the exit code — is
// exercisable without a shell and without a GPU. It returns a numeric exit code
// instead of assigning `process.exitCode`, so a test can call it directly.
//
// All three side effects are ports: `runBatch` defaults to the real dispatcher and
// is the only path that can spawn a child, `log`/`error` default to the console.
// The ordering is the contract: a parse failure, `--help`, a planning failure and
// `--plan-only` all return before `runBatch` is ever called, so none of them can
// create a batch root, take the lock or write a report.
export const runBatchCli = async (argv = [], ports = {}) => {
  const runBatch = typeof ports.runBatch === 'function' ? ports.runBatch : runLocalCoreBatch;
  const log = typeof ports.log === 'function' ? ports.log : (line) => console.log(line);
  const error = typeof ports.error === 'function' ? ports.error : (line) => console.error(line);
  let options;
  try { options = parseBatchArguments(argv); }
  catch (caught) {
    error(caught.message);
    error(usage());
    return 1;
  }
  if (options.help) { log(usage()); return 0; }
  let plan;
  try { plan = planLocalCoreBatch(options); }
  catch (caught) {
    error(caught.message);
    error(usage());
    return 1;
  }
  // Preview: describe the resolved plan and stop. This is the whole point of the
  // flag — an operator reads missions, budgets and output location before the
  // hours-long run — so it must return before any dispatcher call.
  if (options.planOnly) {
    log(JSON.stringify(describeLocalCoreBatchPlan(plan), null, 2));
    return 0;
  }
  try {
    const { report, gateMet } = await runBatch(plan);
    log(JSON.stringify({ batchRoot: plan.batchRoot, fullGate: plan.full, gateMet,
      observed: report.observed, thresholds: report.thresholds, unmet: report.unmet,
      headroomViolations: report.headroomViolations, failureClasses: report.failureClasses }, null, 2));
    log(`[g-local-core-batch] report: ${path.join(plan.batchRoot, 'g-local-core-batch.json')}`);
    return gateMet ? 0 : 1;
  } catch (caught) {
    error(`batch failed: ${caught.message}`);
    return 1;
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await runBatchCli(process.argv.slice(2));
}
