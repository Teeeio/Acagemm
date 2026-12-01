import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolvePythonExecutable } from '../client-runtime/platform-runtime.mjs';
import { WIKI_SELECTION_POLICY_VERSION } from '../client-runtime/experience-selection.mjs';
import { assertKnownOperatorLanguage } from '../client-runtime/operator-language.mjs';
import {
  GPU_ATTEMPT_SCHEMA_VERSION, GPU_SUMMARY_SCHEMA_VERSION, ROUND_FACTS_SCHEMA_VERSION,
  budgetTerminalEvidence, buildConfigFingerprint, collectModelObservationEvidence, combineAttemptOutcome, digestJson,
  evaluateFamilyOutcome, evaluateMissionStopReceipt, hasDurableCollectedExperience, hasDurableCandidateExperience, hexDigest, verifyContinuationAudit,
} from './shared-gpu-acceptance.mjs';
import {
  EXPERIENCE_CONDITIONS, EXPERIENCE_STUDY_GOAL_POLICY_VERSION, EXPERIENCE_STUDY_GOAL_SUFFIX,
  EXPERIENCE_STUDY_SCHEMA_VERSION, studySnapshotIdentity, verifyExperienceConditionAudit,
} from './experience-condition-study.mjs';
import {
  G_LOCAL_CORE_MISSIONS, G_LOCAL_CORE_NOISE_RULE, localCoreMissionForEntry, localCoreObjective,
} from './g-local-core-missions.mjs';
import { evaluateLocalCoreMission, summarizeLocalCoreBatch } from './local-core-acceptance.mjs';

// Acceptance driver only: setup commands, then read-only observation of the
// production autopilot. No candidate injection, fake provider, Gate override,
// second scheduler or direct Runtime state mutation.
//
// Default provider is claude-code so the GPU harness matches the main acceptance
// wording (TEAM_HANDOFF §3.3/§10.3); codex-cli is an explicit override.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exec = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mode = process.env.E2E_AGENT_RUNTIME || 'claude-code';
// Codex-only model tier; ignored by other providers so the recorded config never
// claims a model the provider does not use.
const codexModel = process.env.OPERATOR_CODEX_MODEL || 'gpt-5.6-sol';
// The model is not exposed by the Runtime descriptor, so an env/configured
// value stays "declared" (non-comparable) and an absent one stays "unknown".
const declaredModelValue = String(process.env.E2E_AGENT_MODEL || '').trim();
const declaredModel = declaredModelValue || (mode === 'codex-cli' ? codexModel : 'unknown');
const declaredModelSource = declaredModelValue
  ? 'declared'
  : (mode === 'codex-cli' ? 'configured-default' : 'unknown');
const limit = Number(process.env.E2E_GPU_TIMEOUT_MS || 12 * 60_000);
const families = (process.env.E2E_GPU_FAMILIES || 'affine,reduction,normalization')
  .split(',').map((entry) => entry.trim()).filter(Boolean);
// Which Mission set the family entries name. `default` is the historical
// three-family control-flow fixture and is untouched; `g-local-core` resolves each
// entry as one frozen §15.2 Mission identity (`family@spec`) instead.
const missionSet = String(process.env.E2E_GPU_MISSION_SET || 'default').trim();
assert.ok(['default', 'g-local-core'].includes(missionSet), 'Unknown E2E_GPU_MISSION_SET: ' + missionSet);
const localCore = missionSet === 'g-local-core';
if (localCore) {
  // An unknown or misspelled entry is an error, never a silently different Mission.
  for (const entry of families) {
    assert.ok(localCoreMissionForEntry(entry),
      `Unknown G-LOCAL-CORE Mission: ${entry} (frozen ids: ${G_LOCAL_CORE_MISSIONS.map((item) => item.id).join(', ')})`);
  }
}
const desiredTasks = Number(process.env.E2E_GPU_CANDIDATE_TASKS || 2);
assert.ok(Number.isFinite(limit) && limit >= 30_000 && limit <= 30 * 60_000);
assert.ok(Number.isInteger(desiredTasks) && desiredTasks >= 1 && desiredTasks <= 3);
// G-LOCAL-CORE settles one Candidate per Mission: its target is reachable, so
// reaching it ends the Mission after a single round and the default "two
// completed Candidates plus a continuation round" condition could never be met.
// `E2E_GPU_CANDIDATE_TASKS` stays respected in the default set only.
if (localCore && process.env.E2E_GPU_CANDIDATE_TASKS !== undefined) {
  throw new Error('E2E_GPU_CANDIDATE_TASKS applies to the default Mission set; G-LOCAL-CORE settles one Candidate per Mission');
}
const mainAgentBudgetMs = Number(process.env.OPERATOR_MAIN_AGENT_BUDGET_MS || 180_000);
const logicalCleanupMs = Number(process.env.OPERATOR_CODEX_LOGICAL_CLEANUP_MS || 60_000);

// --- opt-in controlled experience study ------------------------------------
// E2E_EXPERIENCE_CONDITION turns this driver into an explicit study invocation:
// the condition is passed to the Runtime, one fixed KernelWiki snapshot is imported
// through the production HTTP API before the Mission/baseline can start, and the
// condition verifier replaces the strict continuation verifier. Unset means the
// unchanged default driver: no condition env, default goal, strict verifier.
//
// An explicit but unknown/empty condition is invalid and NEVER falls back to the
// default, and a snapshot without a condition is rejected: a study result must
// never be silently produced (or labeled) as an ordinary run. Validation happens
// here, before any CLI/model/GPU/runtime process is spawned.
const studyConditionRaw = process.env.E2E_EXPERIENCE_CONDITION;
const studyCondition = studyConditionRaw === undefined ? null : studyConditionRaw;
const studySnapshotRaw = String(process.env.E2E_KERNEL_WIKI_SNAPSHOT || '').trim();
if (studyCondition !== null && !EXPERIENCE_CONDITIONS.includes(studyCondition)) {
  throw new Error(`E2E_EXPERIENCE_CONDITION must be exactly one of: ${EXPERIENCE_CONDITIONS.join(', ')}`);
}
if (studyCondition === null && studySnapshotRaw) {
  throw new Error('E2E_KERNEL_WIKI_SNAPSHOT requires an explicit E2E_EXPERIENCE_CONDITION');
}
if (studyCondition !== null && !studySnapshotRaw) {
  throw new Error('E2E_KERNEL_WIKI_SNAPSHOT is required for a study condition');
}
const studyEnabled = studyCondition !== null;
// The controlled experience study and G-LOCAL-CORE ask different questions and
// use different Mission identities: the study's `full_success` requires a clean
// rollback, which an adopted round never produces, so an invocation may not claim
// both. Rejected here, before any process is spawned.
if (localCore && studyEnabled) {
  throw new Error('E2E_GPU_MISSION_SET=g-local-core cannot be combined with E2E_EXPERIENCE_CONDITION');
}
let studySnapshotPath = null;
let studySnapshot = null;
let studySnapshotIdentityValue = null;
if (studyEnabled) {
  if (!path.isAbsolute(studySnapshotRaw)) throw new Error('E2E_KERNEL_WIKI_SNAPSHOT must be an absolute path');
  studySnapshotPath = path.resolve(studySnapshotRaw);
  // A missing, unreadable, invalid or digest-mismatched snapshot aborts the whole
  // invocation before any process starts.
  studySnapshot = JSON.parse(await readFile(studySnapshotPath, 'utf8'));
  studySnapshotIdentityValue = studySnapshotIdentity(studySnapshot);
}
// Which implementation language the Mission this driver creates declares
// (E2E_GPU_IMPLEMENTATION). Unset means `pytorch-python`, which is what every
// previous run created, so the default path is unchanged. A diagnostic may name
// any *registered* adapter id from `client-runtime/operator-language.mjs` to
// exercise, end to end, a language the platform declares support for; an unknown
// id is refused here, before any process is spawned, and an id the bound backend
// does not cover is refused later by the preparation admission.
//
// Two fixtures may not be re-labelled. The frozen G-LOCAL-CORE set measures the
// production workflow on its twelve Missions, and its recorded numbers describe
// PyTorch Missions; the controlled experience study's Mission is part of its
// recorded design identity. Both are refused rather than silently reinterpreted.
const implementationLanguage = String(process.env.E2E_GPU_IMPLEMENTATION || 'pytorch-python').trim();
assertKnownOperatorLanguage(implementationLanguage);
if (implementationLanguage !== 'pytorch-python') {
  if (localCore) throw new Error('E2E_GPU_IMPLEMENTATION cannot re-label the frozen G-LOCAL-CORE Mission set');
  if (studyEnabled) throw new Error('E2E_GPU_IMPLEMENTATION cannot be combined with the controlled experience study');
}

// The study goal suffix is appended only when the explicit condition is set; the
// unconfigured default goal stays byte-identical.
const studyGoal = (goal) => (studyEnabled ? `${goal} ${EXPERIENCE_STUDY_GOAL_SUFFIX}` : goal);

const matrix = {
  environments: ['local-shared-gpu'], stages: ['Correctness', 'Full Benchmark'], correctnessCases: 4, warmup: 3, repeats: 10,
  testSpec: { schemaVersion: 'operator-studio.test-spec/v1',
    correctness: { requestedCases: 4, requiredCategories: ['minimal', 'representative', 'boundary', 'ragged'], atol: 1e-5, rtol: 1e-5, requireNamedCases: true },
    benchmark: { requiredProfiles: ['primary', 'small'], primaryProfile: 'primary', warmup: 3, repeats: 10 } },
};
const expressions = {
  affine: "torch.relu(inputs['x'] * 1.25 + inputs['y'] * 0.75 - 0.125)",
  reduction: "(inputs['x'] * inputs['y']).sum(dim=-1)",
  normalization: "inputs['x'] * torch.rsqrt((inputs['x'] * inputs['x']).mean(dim=-1, keepdim=True) + 1e-5)",
};
const sourceFor = (family) => `import torch\n\ndef inputs_for(rows, cols):\n    x = torch.linspace(-2, 2, rows * cols, device='cuda', dtype=torch.float32).reshape(rows, cols)\n    return {'x': x, 'y': x.flip(-1)}\n\ndef get_inputs():\n    return inputs_for(32, 256)\n\ndef get_test_cases():\n    return [\n        {'name': 'minimal', 'category': 'minimal', 'inputs': inputs_for(1, 1)},\n        {'name': 'representative', 'category': 'representative', 'inputs': get_inputs()},\n        {'name': 'boundary', 'category': 'boundary', 'inputs': inputs_for(2, 32)},\n        {'name': 'ragged', 'category': 'ragged', 'inputs': inputs_for(3, 17)},\n    ]\n\ndef get_benchmark_inputs():\n    return [{'name': 'primary', 'inputs': get_inputs()}, {'name': 'small', 'inputs': inputs_for(2, 32)}]\n\ndef reference(inputs):\n    return ${expressions[family]}\n\ndef run(inputs):\n    # Initial implementation deliberately does one redundant device copy.\n    value = ${expressions[family]}\n    return value.clone()\n`;

// Artifact parent override (E2E_GPU_ARTIFACT_DIR). The batch runner keeps the
// large raw run directories outside the repository/scratch snapshot; without the
// override the historical in-repo default is unchanged. Only the parent directory
// is overridden: every run still gets its own mkdtemp runRoot below it, and no
// other driver behavior (matrix, budgets, timeout, families, tasks) is affected.
// How the production Runtime for this attempt is started.
//   runtime           (default, historical): this driver spawns
//                     client-runtime/local-server.mjs itself with a run-scoped env.
//   production-entry: launch through the production TUI's own client
//                     (tools/local-c500-tester/production-api.mjs) — the exact
//                     ensureProductionRuntime + assertProductionPreflight pair
//                     tui.mjs runs at startup, under the env contract the launcher
//                     exports (OPERATOR_TEST_BACKEND, LOCAL_C500_TESTER_HOME,
//                     LOCAL_C500_API_PORT). G-LOCAL-CORE requires the official
//                     entry, not a harness that spawns the server itself.
// The switch changes ONLY how the Runtime process comes up. Mission setup, the
// read-only observation loop, every assertion, the Gate and the evidence written
// by this driver are identical in both modes.
const launchMode = String(process.env.E2E_GPU_LAUNCH_MODE || 'runtime').trim();
assert.ok(['runtime', 'production-entry'].includes(launchMode), 'Unknown E2E_GPU_LAUNCH_MODE: ' + launchMode);
const isProcessAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};

const artifactParentOverride = String(process.env.E2E_GPU_ARTIFACT_DIR || '').trim();
const parent = artifactParentOverride ? path.resolve(artifactParentOverride) : path.join(root, '.tmp-real-agent');
await mkdir(parent, { recursive: true });
const runRoot = await mkdtemp(path.join(parent, 'shared-gpu-'));
const attemptPath = path.join(runRoot, 'attempt.json');
const summaryPath = path.join(runRoot, 'summary.json');
const promptAuditDir = path.join(runRoot, 'bridge', 'prompt-audits');
const runtimeLogPath = path.join(runRoot, 'runtime.log');
console.log('[gpu-agent-e2e] retained artifacts: ' + runRoot);
const reservePort = () => new Promise((resolve, reject) => {
  const server = createServer(); server.on('error', reject);
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
});
const port = await reservePort();
const base = `http://127.0.0.1:${port}`;
let exit = null;
let runtimeSpawned = false;
let child = null;
const logs = [];
const writes = [];
const teardownWrites = [];
const summaries = [];
const familyTargets = [];
const familyStopReceipts = [];
// The production-measured naive-v0 baseline per Mission, read from the live state
// right after the baseline settled. Audit + §15.2 comparison input; never a
// substitute for a missing measurement.
const localCoreBaselines = [];
// The production identity each G-LOCAL-CORE Candidate's settlement was bound to,
// read from the pre-stop state. Retained so a report can show which record the
// verdict rested on instead of only asserting that a binding held.
const localCoreBindings = [];
let teardownStop = null;

// --- read-only response-model observation ---------------------------------
// The responding model is provider-reported `assistant.message.model`, never an
// init/config/env label. This driver only reads the current attempt's own runRoot
// bridge records and the live state projection; the frozen pure helpers in
// scripts/shared-gpu-acceptance.mjs own the binding/summary semantics. Nothing
// here writes workflow state or searches host/history directories.
const providerLabel = mode === 'codex-cli' ? 'codex-cli' : 'claude-code';
const providerRunsDirName = mode === 'codex-cli' ? 'codex-runs' : 'claude-runs';
const modelRunsDir = path.join(runRoot, 'bridge', providerRunsDirName);
const SAFE_RUN_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/u;
const isNonBlank = (value) => typeof value === 'string' && value.trim().length > 0;
// Missions this attempt created. A bridge record for any other Mission is
// historical/foreign and never observed.
const expectedMissionIds = new Set();
// Independently observed start identities, keyed by provider/run. Every distinct
// observed snapshot is retained (never merged first-wins), so the frozen pure
// helper can see a concrete contradiction instead of the driver pre-filtering it.
// The expected session comes only from the real runtime thread identity or the
// final record — never from a DTO, and never relabeled with activeMissionId.
const knownModelRuns = new Map();
const rememberKnownRun = ({ runId, missionId, sessionId }) => {
  if (!isNonBlank(runId)) return;
  const key = providerLabel + ' ' + runId;
  const snapshot = { provider: providerLabel, runId,
    missionId: isNonBlank(missionId) ? missionId : '',
    sessionId: isNonBlank(sessionId) ? sessionId : '' };
  const list = knownModelRuns.get(key) || [];
  if (!list.some((item) => item.missionId === snapshot.missionId && item.sessionId === snapshot.sessionId)) {
    list.push(snapshot);
  }
  knownModelRuns.set(key, list);
};
// Observe every Agent run the live state exposes, including a started run whose
// observation is still unknown: the run identity is retained so a failed,
// recovery or zero-candidate run is never dropped from the required set. This is
// called on every poll AND on the stop receipt / read-only final states.
const observeStateModelRuns = (state) => {
  if (!state || typeof state !== 'object') return;
  const agent = state.agent;
  if (agent?.runId && agent?.runtimeKind === providerLabel) {
    // agent.missionId is the run's own binding; state.activeMissionId is never
    // used to relabel a historical run.
    rememberKnownRun({ runId: agent.runId, missionId: agent.missionId || null, sessionId: agent.threadId || null });
  }
  for (const round of Array.isArray(state.runHistory) ? state.runHistory : []) {
    if (!round?.runId || round?.runtimeKind !== providerLabel) continue;
    // An archived round carries no Mission field of its own; it is left blank so
    // the collector completes it from this attempt's final record instead of
    // relabeling it with the currently active Mission.
    rememberKnownRun({ runId: round.runId, missionId: round.missionId || null, sessionId: round.threadId || null });
  }
};
// Physical final bridge records for the current attempt runRoot only. Every sweep
// REBUILDS the record set from the latest physical reads: a discovered file that
// disappeared, a read/parse failure, or a directory enumeration failure becomes
// an explicit error entry — an earlier successful DTO is never kept as fallback,
// so a run started between two polls cannot be silently dropped and a lost final
// state can never masquerade as observed.
const discoveredRunFiles = new Set();
const bridgeRecords = new Map();
let bridgeEnumerationError = null;
const collectBridgeRecords = async () => {
  let names = null;
  try { names = await readdir(modelRunsDir); bridgeEnumerationError = null; }
  catch (error) { bridgeEnumerationError = `readdir failed: ${error.message}`; }
  const present = new Set();
  if (names) {
    for (const name of names) {
      if (!SAFE_RUN_FILE.test(name) || path.basename(name) !== name) continue;
      present.add(name);
      discoveredRunFiles.add(name);
    }
  }
  for (const name of discoveredRunFiles) {
    if (!names) {
      bridgeRecords.set(name, { fileName: name, record: null,
        error: bridgeEnumerationError || 'run directory enumeration failed' });
      continue;
    }
    if (!present.has(name)) {
      bridgeRecords.set(name, { fileName: name, record: null,
        error: 'run file is missing from the current runRoot' });
      continue;
    }
    const full = path.join(modelRunsDir, name);
    let raw;
    try { raw = await readFile(full, 'utf8'); }
    catch (error) { bridgeRecords.set(name, { fileName: name, record: null, error: `unreadable: ${error.message}` }); continue; }
    try { bridgeRecords.set(name, { fileName: name, record: JSON.parse(raw), error: null }); }
    catch (error) { bridgeRecords.set(name, { fileName: name, record: null, error: `invalid JSON: ${error.message}` }); }
  }
  return { enumerationError: bridgeEnumerationError, discoveredFiles: [...discoveredRunFiles] };
};
// Frozen pure consumer helper: binds each final record DTO to its exact run
// identity and summarizes. Never guesses a session/Mission from a DTO.
const collectModelEvidence = () => collectModelObservationEvidence({
  provider: providerLabel,
  missionIds: [...expectedMissionIds],
  knownRuns: [...knownModelRuns.values()].flat(),
  records: [...bridgeRecords.values()],
});

// --- code/config provenance (read-only) -----------------------------------
const gitText = async (args) => {
  try { const { stdout } = await exec('git', args, { cwd: root, windowsHide: true }); return String(stdout).trim(); }
  catch { return null; }
};
// Observable provider CLI version. An env/self-reported value is only
// "declared" — it never proves what ran and never makes a group N-comparable. If
// it cannot be probed, record "unknown" — never guess.
const probeCliVersion = async (runtime) => {
  const explicit = String(process.env.E2E_AGENT_CLI_VERSION || '').trim();
  if (explicit) return { version: explicit, source: 'declared' };
  const bin = runtime === 'codex-cli' ? (process.env.OPERATOR_CODEX_BIN || 'codex')
    : runtime === 'claude-code' ? (process.env.OPERATOR_CLAUDE_BIN || 'claude') : null;
  if (!bin) return { version: 'unknown', source: 'unknown' };
  try {
    const { stdout } = await exec(bin, ['--version'], { cwd: root, windowsHide: true, timeout: 5_000, shell: process.platform === 'win32' });
    const version = String(stdout).split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)[0] || '';
    return version ? { version, source: 'probe' } : { version: 'unknown', source: 'unknown' };
  } catch {
    return { version: 'unknown', source: 'unknown' };
  }
};
// Actual content digest of the source tree that participates in the run
// (driver/observer, Runtime, round services, Gate, experience contract). This is
// what makes an uncommitted edit change the fingerprint, not just the commit id.
const SOURCE_DIGEST_FILES = [
  'scripts/e2e-shared-gpu-agent-iteration.mjs',
  'scripts/shared-gpu-acceptance.mjs',
  'scripts/experience-condition-study.mjs',
  'scripts/summarize-gpu-agent-runs.mjs',
  'client-runtime/agent-runtime.mjs',
  'client-runtime/mission-project-state.mjs',
  'client-runtime/application/agent-round-service.mjs',
  'client-runtime/application/round-experience-service.mjs',
  'client-runtime/experience-contract.mjs',
  // The module that implements the recorded D selection policy participates in the
  // content digest exactly like the contract that wraps it.
  'client-runtime/experience-selection.mjs',
  'client-runtime/application/benchmark-command.mjs',
];
const collectCodeManifest = async () => {
  const commit = await gitText(['rev-parse', 'HEAD']);
  const porcelain = await gitText(['status', '--porcelain']);
  const dirtyFiles = porcelain ? porcelain.split(/\r?\n/u).filter(Boolean) : [];
  const sourceDigests = [];
  const indexed = await gitText(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    'client-runtime', 'tools', 'scripts', 'package.json', 'package-lock.json']);
  const sources = [...new Set([...SOURCE_DIGEST_FILES, ...(indexed ? indexed.split('\0').filter(Boolean) : [])])].sort();
  for (const relative of sources) {
    try {
      const bytes = await readFile(path.join(root, relative));
      sourceDigests.push({ path: relative, sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}` });
    } catch {
      sourceDigests.push({ path: relative, sha256: null });
    }
  }
  return {
    commit,
    dirty: porcelain === null ? null : dirtyFiles.length > 0,
    dirtyFileCount: porcelain === null ? null : dirtyFiles.length,
    contentDigest: indexed !== null && sourceDigests.every((entry) => entry.sha256) ? digestJson(sourceDigests) : null,
    sourceDigests,
  };
};

const cliVersion = await probeCliVersion(mode);
const codeManifest = await collectCodeManifest();
const config = {
  driver: { schemaVersion: GPU_ATTEMPT_SCHEMA_VERSION, script: 'scripts/e2e-shared-gpu-agent-iteration.mjs' },
  provider: {
    runtime: mode,
    cliVersion: cliVersion.version,
    cliVersionSource: cliVersion.source,
    model: declaredModel,
    modelSource: declaredModelSource,
  },
  backend: { kind: 'local-shared-gpu', executionMode: 'gpu', publishable: false },
  // Requested target; the terminal attempt replaces these with the target the
  // real runner actually reported (resolvedTarget from production evidence).
  // Per-run identifiers such as sourceRunId stay OUT of config (observability
  // only, in attempt.observedTargets) so they can never enter the fingerprint.
  hardware: ['nvidia-gpu'],
  architecture: [],
  device: null,
  driverVersion: null,
  families: [...families],
  candidateTasks: desiredTasks,
  // Which frozen Mission set the family entries name. Kept OUT of the default
  // configuration so an existing fingerprint is not retired by a value that
  // describes nothing about that set.
  ...(localCore ? { missionSet, noiseRule: G_LOCAL_CORE_NOISE_RULE.relativeImprovement } : {}),
  // The language the Mission was created with is a measurement condition — a CUDA
  // Mission and a PyTorch Mission are different experiments — so it enters the
  // fingerprint. Only when it is not the default: the default was already the
  // language of every previous run, and re-stating it would retire every retained
  // fingerprint for a value that describes no change.
  ...(implementationLanguage === 'pytorch-python' ? {} : { implementation: implementationLanguage }),
  matrix: structuredClone(matrix),
  promptPolicy: {
    // The policy that actually governed this round's selection is the production D
    // selection policy, not the obsolete retrieve-only constant. It is recorded in
    // every mode so a fingerprint can never describe a policy that did not run.
    experienceSelectionPolicyVersion: WIKI_SELECTION_POLICY_VERSION,
    roundFactsSchemaVersion: ROUND_FACTS_SCHEMA_VERSION,
    // Study-only fields. All three conditions import the SAME snapshot and use the
    // SAME goal policy, so only experienceCondition distinguishes them; these fields
    // still enter the standard fingerprint like every other configuration value.
    ...(studyEnabled ? {
      experienceCondition: studyCondition,
      wikiSnapshotDigest: studySnapshotIdentityValue.snapshotDigest,
      studyGoalPolicyVersion: EXPERIENCE_STUDY_GOAL_POLICY_VERSION,
    } : {}),
  },
  budgets: { missionBudgetMs: limit, mainAgentBudgetMs, logicalCleanupMs, taskTimeoutSeconds: 120 },
  code: codeManifest,
};
const baseAttempt = {
  schemaVersion: GPU_ATTEMPT_SCHEMA_VERSION,
  attemptId: path.basename(runRoot),
  runRoot,
  phase: 'running',
  status: 'running',
  startedAt: new Date().toISOString(),
  endedAt: null,
  outcome: null,
  fullSuccess: null,
  runtime: mode,
  provider: config.provider,
  backend: config.backend,
  config,
  families: [...families],
  candidateTasks: desiredTasks,
  // How the production Runtime was started. Deliberately OUTSIDE `config`: a
  // fingerprint that only differed by launch path would retire every retained
  // audit and study comparison for a reason that is not a measurement condition.
  // The value is still recorded on the attempt and summary so G-LOCAL-CORE
  // evidence says which path produced it instead of implying it from a script name.
  launch: {
    mode: launchMode,
    entry: launchMode === 'production-entry'
      ? 'tools/local-c500-tester/production-api.mjs#ensureProductionRuntime+assertProductionPreflight'
      : 'direct client-runtime/local-server.mjs spawn',
  },
  code: codeManifest,
  observedTargets: [],
  completedFamilies: [],
  unfinishedFamilies: [...families],
  familyOutcomes: [],
  failure: null,
  cleanup: { runtimeSpawned: false, runtimeExit: null, artifactsRetained: true, artifactsRoot: runRoot },
  evidence: { runRoot, attemptPath, summaryPath, promptAuditDir, runtimeLog: runtimeLogPath },
};
// Write "running" BEFORE the Runtime starts so a killed/interrupted attempt is
// still visible in the ledger instead of vanishing.
await writeFile(attemptPath, JSON.stringify(baseAttempt, null, 2));

// Two deliberately separate identities:
//   * `missionId` is the CLEANUP OWNERSHIP token. It is cleared as soon as this
//     family's production stop is confirmed, so the `finally` teardown can never
//     stop the same Mission twice (and still does on the error/timeout path,
//     where ownership was never released).
//   * `familyMissionId` is the immutable EVIDENCE identity of the Mission this
//     family owns. It is captured once at Mission creation and never cleared, so
//     the post-stop retained-audit lookup, the continuation/study-condition
//     verification, the per-invocation study audit and the retained summary all
//     bind to the real Mission id. The §S1 early stop must not blank it: doing so
//     made every later consumer read `null`, miss the already-retained audit and
//     write evidence with no Mission binding.
let missionId;
let familyMissionId = null;
let failure;
let terminalOutcome = 'failure';
let terminalFullSuccess = false;

// The request/stop helpers are declared OUTSIDE the try so the `finally` cleanup
// (error/timeout path) can reach them lexically. Defining them inside try made
// the finally `stopMissionNow` reference a ReferenceError, so an errored run
// killed its Runtime without ever issuing the production stop.
const request = async (pathname, body) => {
  const method = body === undefined ? 'GET' : 'POST';
  if (method === 'POST') writes.push({ pathname, at: new Date().toISOString() });
  const response = await fetch(base + pathname, { method, headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(`${pathname}: ${response.status} ${JSON.stringify(value)}`), { code: value.code });
  return value;
};
// Teardown stop. This is NOT a workflow write: it is recorded separately and
// never touches the `writes` counter, so it cannot advance the loop or inject a
// candidate. It retains the ORIGINAL HTTP status + body `{state}` in
// `initialReceipt` (never replaced by a later poll) plus every later bounded
// read-only observation/final state. A 202 is only confirmed after one of those
// read-only states proves resource release (never by elapsed time or terminal
// status). It observes the independent start identities in every state it reads.
const stopMissionNow = async (ownedMissionId) => {
  let initialReceipt = null;
  let evaluation;
  try {
    const response = await fetch(base + '/api/actions/stop-mission', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({}), signal: AbortSignal.timeout(120_000) });
    const body = await response.json().catch(() => null);
    teardownWrites.push({ pathname: '/api/actions/stop-mission', statusCode: response.status, at: new Date().toISOString() });
    initialReceipt = { statusCode: response.status, body };
    observeStateModelRuns(body?.state);
    evaluation = evaluateMissionStopReceipt({ missionId: ownedMissionId, receipt: body });
  } catch (error) {
    // A request failure is retained separately from any cleanup failure; nothing
    // is reported as stopped without a real production response.
    return { missionId: ownedMissionId, statusCode: null, confirmed: false,
      reasons: [`stop request failed: ${error.message}`], error: error.message,
      initialReceipt: null, observations: [], finalState: null };
  }
  const observations = [];
  let finalState = null;
  const deadline = Date.now() + 15_000;
  while (!evaluation.confirmed && Date.now() < deadline) {
    await sleep(500);
    let observed;
    try { observed = (await request('/api/state')).state; } catch { break; }
    finalState = observed;
    observeStateModelRuns(observed);
    evaluation = evaluateMissionStopReceipt({ missionId: ownedMissionId, receipt: { state: observed } });
    observations.push({ at: new Date().toISOString(), confirmed: evaluation.confirmed, reasons: evaluation.reasons });
  }
  return { missionId: ownedMissionId, statusCode: initialReceipt.statusCode,
    confirmed: evaluation.confirmed, reasons: evaluation.reasons,
    initialReceipt, observations, finalState };
};

// Declared outside the try because teardown runs in `finally`, which cannot see
// bindings introduced inside the try block. Every exit path must be able to stop
// the Runtime the official entry started for this attempt.
let productionHome = null;
let productionEntry = null;
try {
const runtimeEnv = { ...process.env, API_PORT: String(port), SERVE_WEB: 'false', OPERATOR_RUNTIME_MODE: mode,
  OPERATOR_CODEX_MODEL: codexModel,
  OPERATOR_AUTO_TICK: '1', OPERATOR_AUTO_TICK_INTERVAL_MS: '5000',
  OPERATOR_CODEX_LOGICAL_CLEANUP_MS: String(logicalCleanupMs),
  OPERATOR_MAIN_AGENT_BUDGET_MS: String(mainAgentBudgetMs), OPERATOR_TEST_BACKEND: 'local-shared-gpu',
  OPERATOR_GPU_PYTHON: resolvePythonExecutable({ rootDir: root }),
  OPERATOR_LOCAL_CPU: '0', OPERATOR_LOCAL_C500_MOCK: '0', OPERATOR_LOCAL_C500_SIMULATION: '0',
  OPERATOR_LOCAL_C500_COMMAND: '', OPERATOR_LOCAL_C500_TIMEOUT_SECONDS: '120',
  OPERATOR_DATA_DIR: path.join(runRoot, 'data'), OPERATOR_RUNTIME_DIR: path.join(runRoot, 'runtime'),
  OPERATOR_LOCAL_C500_DIR: path.join(runRoot, 'tasks'), OPERATOR_EXECUTION_PACKAGE_DIR: path.join(runRoot, 'packages'),
  OPERATOR_BRIDGE_DIR: path.join(runRoot, 'bridge'),
};
// The explicit study condition is the ONLY condition this invocation may run with.
// In default mode the ambient variable is removed instead of inherited, so an
// operator shell can never silently change the strict oracle's selection.
if (studyEnabled) runtimeEnv.OPERATOR_EXPERIENCE_CONDITION = studyCondition;
else delete runtimeEnv.OPERATOR_EXPERIENCE_CONDITION;
// The official entry starts the Runtime detached and writes its output into the
// tester home instead of this process's pipes, so diagnostics are pulled from that
// log on demand — a failed startup still shows the Runtime's own reason.
const collectProductionLogs = async () => {
  if (!productionHome) return;
  try { logs.push((await readFile(path.join(productionHome, 'logs', 'runtime.log'), 'utf8')).slice(-20000)); } catch { /* no log yet */ }
};
if (launchMode === 'production-entry') {
  // production-api.mjs resolves its tester home, port and backend at module load,
  // so the run-scoped env has to be in place BEFORE the import, not just before the
  // call. LOCAL_C500_TESTER_HOME keeps the official entry's data and logs inside
  // this attempt's runRoot instead of the operator's real tester home.
  productionHome = path.join(runRoot, 'production-home');
  Object.assign(process.env, runtimeEnv);
  process.env.LOCAL_C500_TESTER_HOME = productionHome;
  process.env.LOCAL_C500_API_PORT = String(port);
  // The same two values the launcher exports for `--backend local-shared-gpu`.
  process.env.OPERATOR_TEST_BACKEND = 'local-shared-gpu';
  // 'replace' keeps a stale instance from an earlier attempt out of this run; the
  // entry refuses to attach to a Runtime whose backend it did not launch itself.
  process.env.OPERATOR_EXISTING_RUNTIME_POLICY = 'replace';
  productionEntry = await import('../tools/local-c500-tester/production-api.mjs');
  await mkdir(path.join(productionHome, 'logs'), { recursive: true });
  await productionEntry.ensureProductionRuntime({ existingRuntimePolicy: 'replace' });
  runtimeSpawned = true;
  // The TUI's own startup gate, in the same order tui.mjs calls them. A preflight
  // failure means the official entry would have refused to start on this backend,
  // so the attempt has to fail here instead of producing evidence from a path the
  // entry itself rejects.
  productionEntry.assertProductionPreflight(await productionEntry.runDoctor());
} else {
  child = spawn(process.execPath, ['client-runtime/local-server.mjs'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: runtimeEnv,
  });
  runtimeSpawned = true;
  child.stdout.on('data', (value) => logs.push(String(value)));
  child.stderr.on('data', (value) => logs.push(String(value)));
  child.on('error', (error) => { exit = { error: error.message }; });
  child.on('exit', (code, signal) => { exit = { code, signal }; });
}

// --- read-only observation helpers ----------------------------------------
const candidateDigestOf = (task) => hexDigest(task?.payload?.candidate?.digest || task?.result?.environment?.candidateDigest);
// Digests reach this harness in two string forms: `candidateDigestOf` normalizes to
// bare lowercase hex, while the live state records (`benchmark.candidate.digest`,
// `decisionReview.gate.decision.binding.candidateDigest`) keep their `sha256:`
// prefix. Comparing the two forms directly reports a mismatch where the Candidate
// is in fact identical, so every digest comparison goes through this.
const sameDigest = (left, right) => {
  const a = hexDigest(left);
  const b = hexDigest(right);
  return a !== null && b !== null && a === b;
};
const candidateSourceRunIdOf = (task) => task?.payload?.candidate?.sourceRunId
  || task?.payload?.candidateSourceRunId || null;
const queueRequestIdOf = (task) => task?.payload?.requestId || null;
const orderCompleted = (completedTasks) => [...completedTasks].sort((a, b) => {
  const at = Date.parse(a?.completedAt || '') || 0;
  const bt = Date.parse(b?.completedAt || '') || 0;
  return at - bt || String(a?.taskId || a?.id || '').localeCompare(String(b?.taskId || b?.id || ''));
});
// The verified candidate's own archive, bound by candidate digest AND the durable
// queue request id. Never by "the run this harness happened to start first".
const archivedRoundsForTask = (state, task) => {
  const digest = candidateDigestOf(task);
  const queueRequestId = queueRequestIdOf(task);
  if (!digest || !queueRequestId) return [];
  return (state?.runHistory || []).filter((round) => hexDigest(round?.candidateDigest) === digest
    && round?.queueRequestId === queueRequestId);
};
// The production decision that settles a G-LOCAL-CORE Candidate. Read from the
// live state projection — the same object the round archive stores — and accepted
// only when it carries a terminal resolution AND names a Candidate this attempt
// really observed complete. An unresolved review is not a settlement; a review
// bound to some other Candidate is not this Mission's settlement. The Gate's own
// adoption/progress status is passed through verbatim, or as null when the Gate
// recorded no decision; it is never inferred from the resolution outcome.
const LOCAL_CORE_RESOLUTIONS = ['adopt', 'retain', 'reference', 'reject'];
const localCoreSettledReview = (state, completedTasks) => {
  const review = state?.decisionReview;
  if (!review || !isNonBlank(review.candidateId)) return null;
  const outcome = review.resolution?.outcome;
  if (!LOCAL_CORE_RESOLUTIONS.includes(outcome)) return null;
  const task = orderCompleted(completedTasks)
    .find((item) => item.payload?.candidate?.id === review.candidateId);
  if (!task) return null;
  const decision = review.gate?.decision || null;
  return {
    candidateId: review.candidateId,
    taskId: task.taskId,
    candidateDigest: candidateDigestOf(task) || null,
    resolutionOutcome: outcome,
    recommendation: review.recommendation || null,
    resolutionNote: review.resolution?.note || null,
    gateResult: review.gate?.result || null,
    gatePassed: review.gate?.passed ?? null,
    adoptionStatus: decision?.adoption?.status || null,
    progressStatus: decision?.progress?.status || null,
    stage: state?.stage || null,
    receivedAt: new Date().toISOString(),
  };
};
// The production decision per completed Candidate, bound by candidate digest.
// The archived round is authoritative — it is the same object the round ledger
// kept — and the live settlement only fills a field the archive did not record
// for the Candidate it actually settled. Which source supplied each value is
// retained (`settledBy`) so a report never presents an observation as an archive
// read, or the reverse.
const localCoreDecisionsFor = (state, completedTasks, settlement) => completedTasks.map((task) => {
  const digest = candidateDigestOf(task) || null;
  const round = archivedRoundsForTask(state, task)[0] || null;
  const review = round?.decisionReview || null;
  const decision = review?.gate?.decision || null;
  const observed = settlement && sameDigest(settlement.candidateDigest, digest) ? settlement : null;
  const pick = (archived, live) => (archived ?? live ?? null);
  return {
    candidateDigest: digest,
    taskId: task.taskId || null,
    roundId: round?.roundId || null,
    resolutionOutcome: pick(review?.resolution?.outcome, observed?.resolutionOutcome),
    recommendation: pick(review?.recommendation, observed?.recommendation),
    gateResult: pick(review?.gate?.result, observed?.gateResult),
    gatePassed: pick(review?.gate?.passed, observed?.gatePassed),
    adoptionStatus: pick(decision?.adoption?.status, observed?.adoptionStatus),
    progressStatus: pick(decision?.progress?.status, observed?.progressStatus),
    settledBy: decision ? 'archived-round-gate' : observed ? 'observed-settlement' : 'none',
  };
});
// Select the retained pre-send audit for exactly the frozen target round. Never
// the newest file and never state.agent.runId (which may be a third round or a
// same-round recovery attempt).
const findRetainedAudit = async ({ auditDir, missionId, roundId, sourceRunId }) => {
  let names = [];
  try { names = await readdir(auditDir); } catch { return { audit: null, path: null, matched: [] }; }
  const matched = [];
  for (const name of names.filter((item) => item.endsWith('.json')).sort()) {
    const full = path.join(auditDir, name);
    let parsed;
    try { parsed = JSON.parse(await readFile(full, 'utf8')); } catch { continue; }
    if (parsed?.missionId !== missionId || parsed?.roundId !== roundId || parsed?.deliveryStage !== 'prepared-before-send') continue;
    matched.push({ path: full, runId: parsed.runId || null, createdAt: parsed.createdAt || null, audit: parsed });
  }
  const candidates = matched.filter((item) => item.runId && item.runId !== sourceRunId)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      || String(a.runId).localeCompare(String(b.runId)));
  return { audit: candidates[0]?.audit || null, path: candidates[0]?.path || null, matched };
};

  let health;
  for (let attempt = 0; attempt < 120; attempt++) {
    try { health = await request('/api/health'); break; } catch { if (exit) break; await sleep(250); }
  }
  if (!health) await collectProductionLogs();
  assert.ok(health, 'Runtime did not start: ' + logs.join(''));
  assert.equal(health.runtime.mode, mode);
  assert.equal(health.runtime.connected, true, JSON.stringify(health.runtime));
  assert.equal(health.testBackend.kind, 'local-shared-gpu');
  // The live Runtime descriptor is a real observation of the provider CLI
  // version; it outranks an env declaration or a bare --version probe.
  const descriptorVersion = typeof health.runtime?.version === 'string' && health.runtime.version.trim()
    ? health.runtime.version.trim() : null;
  if (descriptorVersion) {
    config.provider.cliVersion = descriptorVersion;
    config.provider.cliVersionSource = 'runtime-descriptor';
  }
  for (const family of families) {
    // The Mission's own identity and content. In the default set these are the
    // historical fixture values, byte-identical; in G-LOCAL-CORE they come from
    // the frozen Mission, never from a default that happens to be nearby.
    const mission = localCore ? localCoreMissionForEntry(family) : null;
    if (!localCore) assert.ok(Object.hasOwn(expressions, family), 'Unknown family: ' + family);
    const source = mission ? mission.source : sourceFor(family).replace(
      "x = torch.linspace(-2, 2, rows * cols, device='cuda', dtype=torch.float32).reshape(rows, cols)",
      "x = (torch.linspace(-2, 2, rows * cols, device='cuda', dtype=torch.float32) + 3).reshape(rows, cols)",
    );
    const missionOperator = mission ? mission.operator : `generic_${family}`;
    // This Mission's own production-measured naive-v0 value, read once the
    // baseline really settled below. Null means "not measured", never zero.
    let localCoreBaselineValue = null;
    const project = (await request('/api/projects', { name: `gpu-${family}`, root: path.join(runRoot, 'projects', family), initializeGit: true })).project;
    await writeFile(path.join(project.repository, 'run.py'), source, 'utf8');
    await exec('git', ['add', 'run.py'], { cwd: project.repository, windowsHide: true });
    await exec('git', ['-c', 'user.name=Operator Studio E2E', '-c', 'user.email=e2e@operator.studio', 'commit', '-m', 'Add independent GPU baseline'], { cwd: project.repository, windowsHide: true });
    // Study mode imports the one fixed snapshot through the existing production HTTP
    // API immediately after project creation and BEFORE the Mission exists or any
    // baseline can auto-start, so all three conditions share one identical source and
    // the import can never race a round. The import result is retained verbatim; the
    // default driver does not touch experiences at all.
    let studyImport = null;
    if (studyEnabled) {
      const imported = await request(`/api/projects/${project.id}/experiences/import-kernel-wiki`, {
        snapshot: studySnapshot, author: `experience-condition-study/${studyCondition}`,
      });
      studyImport = {
        requested: { projectId: project.id, sourceCommit: studySnapshotIdentityValue.sourceCommit,
          snapshotDigest: studySnapshotIdentityValue.snapshotDigest, unitCount: studySnapshotIdentityValue.unitCount },
        result: imported?.result ?? null,
        changed: imported?.changed ?? null,
      };
    }
    // 99.9999% 是刻意不可达的，不是占位符。它的作用是让每一轮都判成
    // `reference`/`reject` 而不是 `adopt`，从而稳定驱动「首轮结束后启动下一轮」
    // 的控制流——CPU driver 用的是同一手法，
    // docs/development/CODEX_AGENT_DIAGNOSTIC_HANDOFF.md §0.5 明说了这一点
    // （"目标刻意设置为几乎不可能达到的 ... 而不是评测优化算法"）。
    // 把它"修好"成可达值之前，先看这条字符串的两个冻结消费者：goal 是受控经验研究
    // 设计身份的一部分（docs/development/EXPERIENCE_STUDY_CONTRACT.md），而该研究
    // 每次调用的停止判据 `full_success` 要求至少一次干净回滚，首个候选一旦被采纳就
    // 不再保证有回滚。已核实的结果：真实硬件上从未出现过 `eligible`/`adopt`，采纳路径
    // 只被仿真冷启动（targetRelativeImprovement 0.2）走到过，那里 publication 依约
    // 仍被阻塞（publication.execution_not_live）。
    const goal = mission ? mission.goal : studyGoal(`优化 ${family} GPU 算子 run.py 的 run(inputs)，FP32，shape=32x256，latency p50 相对 baseline 提升至少 99.9999%，通过 4/4 Correctness 和 Full Benchmark。只修改 run.py 中的实现，不改 reference/get_test_cases/get_benchmark_inputs，不改测试矩阵；禁止本地跑测试、安装依赖、使用网络、修改工作区外文件。候选必须是有界真实 Diff，立即完成一个小优化（例如消除冗余 copy），由系统统一 GPU 队列验证。后续轮次根据真实反馈尝试另一个不同 Diff，不能只给分析。`);
    const created = await request('/api/missions', { projectId: project.id,
      title: mission ? mission.title : `${family} generic GPU iteration`, operator: missionOperator, goal,
      hardware: ['local-shared-gpu'], implementation: implementationLanguage, metric: 'latency p50', testMatrix: matrix, missionBudgetMs: limit,
      objective: mission ? localCoreObjective(mission)
        : { mode: 'threshold', metric: 'latency p50', direction: 'minimize', targetRelativeImprovement: 0.999999 } });
    missionId = created.state.activeMissionId;
    // The immutable evidence identity of this family's Mission (see above): it is
    // never cleared, not even by the confirmed early stop.
    familyMissionId = missionId;
    // The expected Mission set is fixed when the Mission is created: only runs
    // bound to one of these Missions may ever contribute model evidence.
    if (isNonBlank(familyMissionId)) expectedMissionIds.add(familyMissionId);
    await request('/api/actions/start-benchmark', { purpose: 'baseline', baselineKind: 'naive_v0', runPy: source, operator: missionOperator, matrix, timeoutSeconds: 120,
      baselineSource: { authority: 'generated', kind: 'naive_v0', type: 'naive_v0', repository: 'mission-workspace', commit: `gpu-${family}-v0`, path: 'run.py', operator: missionOperator, expandedSingleFile: true, basedOn: 'v0' } });
    let state;
    const baselineDeadline = Date.now() + 150_000;
    while (Date.now() < baselineDeadline) {
      state = (await request('/api/state')).state;
      observeStateModelRuns(state);
      if (state.baseline?.status === 'complete' && state.benchmark?.status === 'idle') break;
      if (state.benchmark?.status === 'failed') throw new Error('Baseline failed: ' + JSON.stringify(state.benchmark));
      await sleep(500);
    }
    assert.equal(state.baseline?.status, 'complete', 'Baseline stalled: ' + JSON.stringify(state.benchmark));
    // The Mission's own settled naive-v0 measurement. Retained verbatim (and left
    // null when the production baseline did not report one) so the §15.2 verdict
    // compares the candidate against the same number the Gate did, and reports
    // "not measured" rather than inventing a zero.
    const baselineEvidence = state.baseline?.evidence || null;
    localCoreBaselines.push({ family, evidence: baselineEvidence ? structuredClone(baselineEvidence) : null });
    localCoreBaselineValue = baselineEvidence?.value ?? null;
    // Record the target the real runner actually probed, not a declaration.
    const observedTarget = state.iterationStats?.resolvedTarget || null;
    if (observedTarget) familyTargets.push({ family, ...structuredClone(observedTarget) });
    console.log(`[gpu-agent-e2e] ${family}: GPU baseline complete`);
    // Auto-tick may start the Agent immediately after baseline completion. Make
    // this acceptance driver idempotent: reuse that run instead of turning a
    // harmless start race into a terminal 409 failure.
    let started;
    const observedBeforeStart = (await request('/api/state')).state;
    observeStateModelRuns(observedBeforeStart);
    if (observedBeforeStart.agent?.status === 'running' && observedBeforeStart.agent?.missionId === familyMissionId) {
      started = { state: observedBeforeStart };
    } else {
      try {
        started = await request(`/api/missions/${familyMissionId}/runs`, { goal });
      } catch (error) {
        if (error.code !== 'AGENT_RUN_ALREADY_ACTIVE') throw error;
        const recovered = (await request('/api/state')).state;
        assert.equal(recovered.agent?.missionId, familyMissionId, '409 active run belongs to another Mission');
        assert.equal(recovered.agent?.status, 'running', '409 active run is not running');
        started = { state: recovered };
      }
    }
    observeStateModelRuns(started.state);
    const firstRun = started.state.agent.runId;
    const writesAtStart = writes.length;
    const deadline = Date.now() + limit;
    let commandRecoveryStartedAt = null;
    // The settled production decision for this Mission's first Candidate, captured
    // from the live projection at the moment the observer loop left (§15.2). Null
    // unless G-LOCAL-CORE actually observed one; the verdict never infers it.
    let localCoreSettlement = null;
    let completed = [];
    let tasks = [];
    let progress = '';
    let budgetTerminalAccepted = false;
    let acceptedBudgetEvidence = null;
    let loopBroke = false;
    while (Date.now() < deadline) {
      state = (await request('/api/state')).state;
      observeStateModelRuns(state);
      tasks = (await request('/api/operator-tests')).tasks.filter((task) => task.payload?.missionId === familyMissionId);
      completed = tasks.filter((task) => task.payload?.purpose === 'candidate' && task.status === 'completed');
      const next = JSON.stringify({ family, stage: state.stage, agent: state.agent?.status, runId: state.agent?.runId, test: state.benchmark?.status, round: state.iterationStats?.round, completed: completed.length, experience: state.iterationStats?.experienceCollection, failure: state.workflowFailure?.code });
      if (next !== progress) { console.log('[gpu-agent-e2e] ' + next); progress = next; }
      await writeFile(path.join(runRoot, family + '-state.json'), JSON.stringify({ state, tasks }, null, 2));
      // Do not stop at the first completed task: the P2 acceptance must prove that
      // a rejected/reference Candidate is archived and the production loop
      // automatically resumes a fresh Agent round. A multi-round run is mandatory
      // whenever the default (two tasks) is used.
      const firstVerifiedTask = orderCompleted(completed)[0] || null;
      const firstMatches = firstVerifiedTask ? archivedRoundsForTask(state, firstVerifiedTask) : [];
      const firstSourceRound = firstMatches.length === 1 ? firstMatches[0] : null;
      const firstProducingRunId = firstVerifiedTask
        ? (candidateSourceRunIdOf(firstVerifiedTask) || firstSourceRound?.runId || null) : null;
      const continuedRound = Boolean(state.agent?.runId && firstProducingRunId && state.agent.runId !== firstProducingRunId);
      const enoughRounds = desiredTasks < 2 || (Boolean(firstSourceRound) && continuedRound);
      // G-LOCAL-CORE: the unit of this gate is one settled Candidate per Mission.
      // The Mission's target is reachable, so reaching it ends the Mission after a
      // single round — waiting for a second completed Candidate (or for the
      // rollback that only an unmet target produces) would time out on precisely
      // the Missions the gate exists to observe.
      if (localCore && completed.length >= 1) {
        const settledReview = localCoreSettledReview(state, completed);
        if (settledReview) {
          localCoreSettlement = { settlement: settledReview, observedAt: new Date().toISOString(),
            round: state.iterationStats?.round ?? null, loopStatus: state.iterationStats?.loopStatus ?? null };
          loopBroke = true;
          break;
        }
      }
      // Observation-ready, not "created this round": the production collector
      // reports `existing > 0` when the round's inspection idempotently matched an
      // already-durable record, which is exactly as observable as a new one. The
      // frozen §S1 predicate replaces the recorded-only test here; waiting for a
      // new record made a real run wait out a collect timeout/recovery and start a
      // third Agent run that was cancelled without a response.
      if (completed.length >= desiredTasks
        && hasDurableCollectedExperience(state.iterationStats?.experienceCollection)
        && enoughRounds) { loopBroke = true; break; }
      // A bounded provider/round budget may legitimately stop the loop before a
      // second Candidate. Only accept that terminal with a recorded budget reason
      // AND confirmed resource release; needs_human alone is never enough.
      const budget = budgetTerminalEvidence(state, { missionId: familyMissionId, runId: state.agent?.runId ?? null });
      const budgetReady = desiredTasks >= 2 && budget.safe && Boolean(firstSourceRound) && continuedRound
        && completed.length >= 1;
      // A later cancelled/failed test can replace the collection projection with
      // skipped/zero after this completed candidate's experience was persisted.
      // Only a fresh repository read bound to that exact task may recover it.
      // The normal positive-counter fast path above still stops before extra I/O.
      let durableCandidateExperience = false;
      if (!localCore && (budgetReady || (completed.length >= desiredTasks && enoughRounds))) {
        const persisted = (await request(`/api/projects/${project.id}/experiences`)).experiences;
        durableCandidateExperience = hasDurableCandidateExperience({ experiences: persisted,
          task: firstVerifiedTask, missionId: familyMissionId, projectId: project.id });
      }
      if (!localCore && completed.length >= desiredTasks && enoughRounds && durableCandidateExperience) {
        loopBroke = true;
        break;
      }
      const safeBudgetTerminal = budgetReady && durableCandidateExperience;
      if (safeBudgetTerminal) {
        budgetTerminalAccepted = true;
        acceptedBudgetEvidence = budget;
        loopBroke = true;
        break;
      }
      if (['needs_human', 'failed', 'budget_exhausted'].includes(state.iterationStats?.loopStatus)) {
        // A command effect may have committed its state just after this
        // read-only projection. Give the production auto-tick a bounded
        // recovery window before treating the blocker as terminal.
        if (state.workflowFailure?.code === 'COMMAND_PENDING_RECOVERY') {
          commandRecoveryStartedAt ??= Date.now();
        }
        if (state.workflowFailure?.code === 'COMMAND_PENDING_RECOVERY' && Date.now() < commandRecoveryStartedAt + 30_000) {
          await sleep(1000);
          continue;
        }
        throw new Error('Iteration stopped: ' + JSON.stringify({
          iterationStats: state.iterationStats,
          workflowFailure: state.workflowFailure,
          budgetEvidence: budget,
        }));
      }
      commandRecoveryStartedAt = null;
      // A dead Runtime must abort the observer loop in both launch modes. In
      // production-entry mode this process has no child handle, so liveness comes
      // from the official entry's own PID record instead of a `child` event.
      if (launchMode === 'production-entry') {
        const entryPid = Number(productionEntry?.readRuntimePid() || 0);
        if (!Number.isInteger(entryPid) || entryPid <= 0 || !isProcessAlive(entryPid)) {
          exit = { code: null, signal: 'production-runtime-exited', pid: entryPid || null };
        }
      }
      if (exit) throw new Error('Runtime exited: ' + JSON.stringify(exit));
      await sleep(1000);
    }
    if (!loopBroke && Date.now() >= deadline) {
      throw Object.assign(new Error(`GPU acceptance timed out for ${family} before the two-round path completed`), { code: 'E2E_TIMEOUT' });
    }
    // §S1: leaving the observer loop means this round's durable experience is
    // already observable. Request the existing production stop IMMEDIATELY — before
    // any further experience/audit filesystem or API read — so the live loop cannot
    // start another Agent round while this harness validates (a third, response-less
    // cancelled run was exactly what made the frozen real invocation non-comparable).
    //
    // The stop receipt is retained even if a validation below throws, and an
    // unconfirmed stop still fails the invocation. The production stop's returned
    // states only ever add model-run observations: every candidate/audit/rollback
    // binding below stays on the PRE-STOP observation state captured here, which no
    // stop receipt may overwrite.
    //
    // The stop is requested with the cleanup-ownership token (`missionId`); the
    // Mission identity every validation/summary below binds to is the separate,
    // immutable `familyMissionId`, which this successful stop never clears.
    const preStopState = state;
    const stopReceipt = await stopMissionNow(missionId);
    familyStopReceipts.push({ family, ...stopReceipt });
    // Read the current Mission's retained bridge records after the production stop
    // but before the Runtime is torn down: a run started between two polls (or a
    // teardown/recovery run) must not be lost. Read-only; expected Mission gate.
    await collectBridgeRecords();
    if (!stopReceipt.confirmed) {
      throw Object.assign(new Error(`Mission stop for ${family} was not confirmed: ${stopReceipt.reasons.join(', ')}`),
        { code: 'MISSION_STOP_UNCONFIRMED' });
    }
    // The Mission is stopped: the `finally` teardown must not stop it a second
    // time. Release ONLY the cleanup-ownership token — `familyMissionId` stays the
    // binding identity for the retained-audit lookup, the continuation/condition
    // verification, the study audit and the summary below.
    missionId = null;
    assert.ok(completed.length >= (localCore ? 1 : budgetTerminalAccepted ? 1 : desiredTasks),
      'Insufficient completed real Candidate tasks');
    assert.equal(writes.length, writesAtStart, 'Harness must not drive automatic iterations');
    const experiences = (await request(`/api/projects/${project.id}/experiences`)).experiences;
    if (!localCore) assert.ok(hasDurableCandidateExperience({ experiences, task: orderCompleted(completed)[0],
      missionId: familyMissionId, projectId: project.id }),
    'Completed candidate has no uniquely bound durable execution experience');
    let sourceRound = null;
    let candidateSourceRunId = null;
    let rollbackEvents = [];
    let continuationAudit = null;
    // Violated evidence bindings for THIS Mission. The default set asserts on the
    // first violation (unchanged behavior); G-LOCAL-CORE reports them so one
    // Mission's broken binding is one Mission's outcome instead of the whole set's.
    const bindingConflicts = [];
    // G-LOCAL-CORE settles the Mission on its first Candidate. The two-round
    // continuation block below is the default set's control-flow contract (an
    // unmet target, an archived round, a clean rollback and the next round's
    // pre-send audit); it is not this gate's contract and an adopted round cannot
    // satisfy it. This branch therefore reads the production decision the Gate
    // itself recorded and cross-checks every identity around it, instead of
    // asserting a rollback that a reached target never makes.
    if (localCore) {
      const ordered = orderCompleted(completed);
      assert.ok(ordered.length >= 1, 'no completed real Candidate task to bind the G-LOCAL-CORE verdict to');
      // Bind to the Candidate the production record actually names, and only fall
      // back to the earliest completed one when no record named any. Binding to
      // "the first completed task" would attribute a second, concurrently finished
      // Candidate's settlement to the first one.
      const review = preStopState.decisionReview || null;
      const reviewCandidateId = isNonBlank(review?.candidateId) ? review.candidateId : null;
      const settledTask = ordered.find((task) => task.payload?.candidate?.id === reviewCandidateId) || ordered[0];
      const settledDigest = candidateDigestOf(settledTask);
      assert.ok(settledDigest, 'the settled G-LOCAL-CORE Candidate has no digest to bind');
      // The round archive is NOT this path's authority. A round is archived by the
      // next round's `resetMissionRunState`, and a reached target ends the Mission
      // with no next round — so an adopted Mission has an empty `runHistory` by
      // construction. Requiring an archive here would fail exactly the Missions
      // this gate exists to observe. The authority is the production Gate's own
      // recorded evidence binding, which names the Candidate by id, digest, Mission
      // and source run: the same identity triple the Gate itself judged.
      const gate = review?.gate || null;
      const binding = gate?.decision?.binding || null;
      const archived = archivedRoundsForTask(preStopState, settledTask);
      sourceRound = archived[0] || null;
      candidateSourceRunId = candidateSourceRunIdOf(settledTask) || sourceRound?.candidateSourceRunId
        || sourceRound?.roundFacts?.previous?.candidateSourceRunId || preStopState.agent?.runId || null;
      rollbackEvents = (preStopState.runtimeEvents || []).filter((event) => event.type === 'workflow.round_rolled_back');
      // What the production record actually said, retained verbatim so a report can
      // show the binding instead of asserting it happened.
      const localCoreBinding = {
        digest: settledDigest,
        observedAt: new Date().toISOString(),
        // Whether this Mission DID archive a round, so a reader is never left
        // guessing whether a missing roundId means "not archived" or "not read".
        roundArchived: archived.length > 0,
        roundId: sourceRound?.roundId || null,
        settlementObservedLive: Boolean(localCoreSettlement?.settlement),
        reviewStatus: review?.status || null,
        reviewCandidateId,
        resolutionOutcome: review?.resolution?.outcome || null,
        recommendation: review?.recommendation || null,
        appliedCandidateId: preStopState.appliedCandidateId || null,
        benchmarkCandidateDigest: preStopState.benchmark?.candidate?.digest || null,
        sourceRunId: preStopState.agent?.runId || null,
        gateResult: gate?.result || null,
        gatePassed: gate?.passed ?? null,
        adoptionStatus: gate?.decision?.adoption?.status || null,
        progressStatus: gate?.decision?.progress?.status || null,
        // The Gate's own candidate identity, as the production Gate recorded it.
        gateBinding: binding ? {
          missionId: binding.missionId || null, candidateId: binding.candidateId || null,
          candidateDigest: binding.candidateDigest || null, sourceRunId: binding.sourceRunId || null,
        } : null,
      };
      localCoreBindings.push({ family, ...localCoreBinding });
      // Only genuine mismatches are conflicts. An ABSENT decision is not one — the
      // §15.2 verdict already answers "no production decision" as an unproven
      // Candidate (`candidate_decision_missing`), and turning that absence into a
      // binding conflict here would report two different things as one.
      if (reviewCandidateId && reviewCandidateId !== settledTask.payload?.candidate?.id) {
        bindingConflicts.push('settlement_names_another_candidate');
      }
      if (localCoreBinding.resolutionOutcome && !LOCAL_CORE_RESOLUTIONS.includes(localCoreBinding.resolutionOutcome)) {
        bindingConflicts.push('settlement_resolution_not_terminal');
      }
      if (localCoreBinding.benchmarkCandidateDigest
        && !sameDigest(localCoreBinding.benchmarkCandidateDigest, settledDigest)) {
        bindingConflicts.push('settlement_benchmark_names_another_candidate');
      }
      if (localCoreBinding.appliedCandidateId && reviewCandidateId
        && localCoreBinding.appliedCandidateId !== reviewCandidateId) {
        bindingConflicts.push('settlement_applied_another_candidate');
      }
      // A Gate record that judged a different Candidate, or a different Mission,
      // cannot be read as this Candidate's decision.
      if (binding?.candidateDigest && !sameDigest(binding.candidateDigest, settledDigest)) {
        bindingConflicts.push('gate_bound_another_candidate_digest');
      }
      if (binding?.missionId && binding.missionId !== familyMissionId) {
        bindingConflicts.push('gate_bound_another_mission');
      }
      // The settlement the observer loop watched is cross-checked against the
      // production record, never trusted: a live observation that disagrees is a
      // real inconsistency, reported instead of resolved in either direction.
      const observed = localCoreSettlement?.settlement || null;
      if (observed) {
        if (!sameDigest(observed.candidateDigest, settledDigest)) {
          bindingConflicts.push('settlement_observed_another_candidate');
        }
        if (observed.resolutionOutcome !== localCoreBinding.resolutionOutcome) {
          bindingConflicts.push('settlement_outcome_disagrees_with_record');
        }
        if (observed.adoptionStatus && localCoreBinding.adoptionStatus
          && observed.adoptionStatus !== localCoreBinding.adoptionStatus) {
          bindingConflicts.push('settlement_adoption_disagrees_with_record');
        }
      }
      // When a round archive does exist (a Mission that did start another round),
      // it must agree. It is a cross-check, never a requirement.
      if (sourceRound) {
        if (!sameDigest(sourceRound.candidateDigest, settledDigest)) {
          bindingConflicts.push('archive_names_another_candidate');
        }
        const archivedOutcome = sourceRound.decisionReview?.resolution?.outcome || null;
        if (archivedOutcome && archivedOutcome !== localCoreBinding.resolutionOutcome) {
          bindingConflicts.push('settlement_outcome_disagrees_with_archive');
        }
      }
    } else if (desiredTasks >= 2) {
      const ordered = orderCompleted(completed);
      const verifiedTask = ordered[0];
      assert.ok(verifiedTask, 'no completed real Candidate task to bind the continuation audit to');
      const verifiedDigest = candidateDigestOf(verifiedTask);
      const verifiedQueueRequestId = queueRequestIdOf(verifiedTask);
      assert.ok(verifiedDigest && verifiedQueueRequestId, 'first verified candidate is missing its candidate digest / queue request id');
      const matches = archivedRoundsForTask(preStopState, verifiedTask);
      assert.equal(matches.length, 1, `first verified candidate must match exactly one archived round (found ${matches.length})`);
      sourceRound = matches[0];
      assert.ok(sourceRound.roundId, 'verified candidate archive has no roundId');
      candidateSourceRunId = candidateSourceRunIdOf(verifiedTask)
        || sourceRound.candidateSourceRunId || sourceRound.roundFacts?.previous?.candidateSourceRunId || sourceRound.runId;
      // Same-round recovery: attribute the evidence to the candidate's persisted
      // sourceRunId, never to the fixed first Agent run of the harness.
      const archivedSourceRunId = sourceRound.candidateSourceRunId
        || sourceRound.roundFacts?.previous?.candidateSourceRunId || null;
      if (archivedSourceRunId && candidateSourceRunId) {
        assert.equal(archivedSourceRunId, candidateSourceRunId,
          'archived candidate source run must equal the persisted candidate.sourceRunId (recovery attempts are not re-attributed)');
      }
      const firstOutcome = sourceRound.decisionReview?.resolution?.outcome;
      assert.ok(['reference', 'reject'].includes(firstOutcome), `verified Candidate unexpectedly resolved as ${firstOutcome}`);
      assert.ok(preStopState.agent?.runId && preStopState.agent.runId !== candidateSourceRunId, 'unmet target did not automatically start the next Agent round');
      rollbackEvents = (preStopState.runtimeEvents || []).filter((event) => event.type === 'workflow.round_rolled_back');
      assert.ok(rollbackEvents.length >= 1, 'automatic next round did not record a workspace rollback');
      assert.ok(rollbackEvents.every((event) => event.payload?.workspaceClean === true), 'rollback evidence must confirm a clean workspace');

      // §14.5 continuation observation point, hardened for P2: the audit must be
      // the actual pre-send artifact of the round FROZEN in the verified
      // candidate's own archive target (sourceRound.roundFacts.target.roundId),
      // never the newest retained audit or the current state.agent.runId.
      const targetRoundId = sourceRound.roundFacts?.target?.roundId;
      assert.ok(targetRoundId, 'verified candidate archive has no frozen target roundId');
      const auditScan = await findRetainedAudit({ auditDir: promptAuditDir, missionId: familyMissionId, roundId: targetRoundId, sourceRunId: sourceRound.runId });
      if (auditScan.audit) {
        // Explicit study mode uses the condition verifier; every other mode keeps the
        // original strict continuation verifier unchanged.
        const studyReceipt = studyEnabled
          ? verifyExperienceConditionAudit({ condition: studyCondition, audit: auditScan.audit, sourceRound,
            experiences, missionId: familyMissionId, projectId: project.id, snapshot: studySnapshot })
          : null;
        continuationAudit = {
          path: auditScan.path,
          matchedAuditsForTargetRound: auditScan.matched.map((item) => item.runId),
          selectedBy: 'sourceRound.roundFacts.target.roundId',
          ...(studyReceipt ?? verifyContinuationAudit({ audit: auditScan.audit, sourceRound, experiences, missionId: familyMissionId, projectId: project.id })),
        };
        // Per-invocation study audit: the explicit condition, the fixed snapshot
        // identity, the candidate-bound continuation audit and the ACTUAL selected
        // Wiki identities (as parsed back out of the real prompt).
        if (studyEnabled) {
          await writeFile(path.join(runRoot, 'study-audit.json'), JSON.stringify({
            schemaVersion: EXPERIENCE_STUDY_SCHEMA_VERSION,
            condition: studyCondition,
            snapshot: { path: studySnapshotPath, ...studySnapshotIdentityValue },
            projectId: project.id,
            missionId: familyMissionId,
            family,
            candidate: {
              taskId: verifiedTask.taskId,
              candidateId: verifiedTask.payload.candidate.id,
              candidateDigest: candidateDigestOf(verifiedTask),
              queueRequestId: verifiedTask.payload.requestId,
            },
            import: studyImport,
            continuationAudit: studyReceipt,
          }, null, 2));
        }
      } else {
        // A budget-safe terminal may stop before the continuation audit exists;
        // full two-round success can never pass without it.
        assert.ok(budgetTerminalAccepted, `no retained pre-send audit for the actual continuation round ${targetRoundId}`);
      }
    }
    // The evidence binding every Candidate must satisfy. Collected rather than
    // asserted here so the same rule can be enforced (default set) or reported
    // per Mission (G-LOCAL-CORE) without two copies of it drifting apart.
    for (const task of completed) {
      const where = String(task.taskId || task.id || 'candidate');
      if (task.resourceRelease?.confirmed !== true) bindingConflicts.push(`resource_release_unconfirmed:${where}`);
      if (task.result?.environment?.source !== 'local-shared-gpu') bindingConflicts.push(`environment_not_local_shared_gpu:${where}`);
      if (task.result?.environment?.publishable !== false) bindingConflicts.push(`evidence_marked_publishable:${where}`);
      if (task.payload?.candidate?.digest !== task.result?.environment?.candidateDigest) bindingConflicts.push(`candidate_digest_mismatch:${where}`);
      if (!(task.result?.benchmark || []).every((row) => row.correctness?.passed)) bindingConflicts.push(`correctness_not_passed:${where}`);
      const profiles = (task.result?.benchmark || []).map((row) => row.profile);
      if (JSON.stringify(profiles) !== JSON.stringify(['primary', 'small'])) bindingConflicts.push(`profiles_incomplete:${where}`);
      if (!task.payload?.packageDigest || !task.payload?.admissionId) bindingConflicts.push(`package_identity_missing:${where}`);
    }
    if (new Set(completed.map((task) => task.payload.candidate.digest)).size !== completed.length) {
      bindingConflicts.push('duplicate_candidate_digest');
    }
    // The default set keeps its original behavior exactly: the first violated
    // binding fails the invocation.
    if (!localCore) assert.deepEqual(bindingConflicts, [], 'Candidate evidence binding violated: ' + bindingConflicts.join(', '));
    assert.ok(experiences?.some((item) => item.source === 'execution' && item.verification.publishable === false), 'No trusted experience observation');
    const localCoreVerdict = localCore ? evaluateLocalCoreMission({
      missionId: familyMissionId,
      headroom: mission?.headroom || null,
      completedTasks: completed,
      decisions: localCoreDecisionsFor(preStopState, completed, localCoreSettlement?.settlement || null),
      baselinePrimaryValue: localCoreBaselineValue,
      stopConfirmed: stopReceipt.confirmed === true,
      bindingConflicts,
    }) : null;
    const familyOutcome = localCore
      ? {
        // The gate's own verdict, mapped onto the attempt outcome vocabulary so
        // `combineAttemptOutcome` keeps working unmodified. Every outcome except
        // `failure` means the Mission settled with a fully-correct Candidate and a
        // confirmed release; which of them it was is carried by `localCore`.
        outcome: localCoreVerdict.outcome === 'failure' ? 'failure' : 'full_success',
        fullSuccess: localCoreVerdict.outcome !== 'failure',
        reasons: localCoreVerdict.reasons,
      }
      : evaluateFamilyOutcome({
        desiredTasks, completedTasks: completed,
        // Only the evidence object from budgetTerminalEvidence() may mark a safe
        // terminal; a bare flag can never be promoted to budget_terminal.
        budgetTerminal: acceptedBudgetEvidence,
        continuationAudit, rollbackEvents,
      });
    const budgetEvidence = acceptedBudgetEvidence;
    summaries.push({
      family, missionId: familyMissionId, firstRun, sourceRunId: candidateSourceRunId, sourceRoundId: sourceRound?.roundId || null,
      sourceRoundTargetRoundId: sourceRound?.roundFacts?.target?.roundId || null,
      firstRoundOutcome: sourceRound?.decisionReview?.resolution?.outcome || null,
      outcome: familyOutcome.outcome, fullSuccess: familyOutcome.fullSuccess, outcomeReasons: familyOutcome.reasons,
      // G-LOCAL-CORE verdict (§15.2/§15.4) and its raw inputs, verbatim. Null for
      // the default set, whose contract is unchanged.
      localCore: localCoreVerdict,
      localCoreSettlement: localCoreSettlement || null,
      localCoreBinding: localCoreBindings.at(-1) || null,
      localCoreBaseline: localCoreBaselines.at(-1) || null,
      bindingConflicts,
      budgetTerminalAccepted, budgetTerminalEvidence: budgetEvidence,
      // The real production stop receipt, requested as soon as the observer loop
      // left (§S1). Retained here AND in cleanup.stopReceipts even when a later
      // validation throws. `continuedRun` comes from the pre-stop state.
      stopReceipt,
      continuationAudit, continuedRun: preStopState.agent?.runId || null, rollbackCount: rollbackEvents.length,
      completed: completed.map((task) => ({ taskId: task.taskId, candidateDigest: task.payload.candidate.digest,
        candidateSourceRunId: candidateSourceRunIdOf(task), queueRequestId: queueRequestIdOf(task), packageDigest: task.payload.packageDigest })),
      workflowWritesAfterStart: writes.length - writesAtStart, experienceCount: experiences.length,
      // Study provenance is retained verbatim (condition, fixed snapshot identity and
      // the real production import outcome). Null for a default invocation.
      study: studyEnabled ? {
        condition: studyCondition,
        snapshot: { path: studySnapshotPath, ...studySnapshotIdentityValue },
        import: studyImport,
      } : null,
      observedTarget: observedTarget ? { hardware: observedTarget.hardware || [], architecture: observedTarget.architecture || [],
        device: observedTarget.device || null, driverVersion: observedTarget.driverVersion || null, backend: observedTarget.backend || null } : null,
    });
    // The owned Mission was already stopped through the real production API as soon
    // as this family left its observer loop (§S1); an unconfirmed release can never
    // be a full_success and forbids starting the next Mission.
    assert.notEqual(familyOutcome.outcome, 'failure', `GPU family acceptance failed: ${familyOutcome.reasons.join(', ')}`);
  }
} catch (error) { failure = { message: error.message, code: error.code || null, stack: error.stack }; }
finally {
  // Teardown: stop the still-owned current Mission through the same production
  // API before terminating the Runtime, on error/timeout as well as on the normal
  // path. The original failure is preserved separately; a stop failure never
  // replaces it. Teardown never advances the loop or injects a candidate.
  if (missionId && runtimeSpawned && !exit) {
    try {
      teardownStop = await stopMissionNow(missionId);
      await collectBridgeRecords();
    } catch (error) {
      teardownStop = { missionId, confirmed: false, statusCode: null,
        reasons: [`stop request failed: ${error.message}`], error: error.message };
    }
    missionId = null;
  }
  // Preserve the entire disposable acceptance project and receipts for audit.
  // In production-entry mode the Runtime is the official entry's own detached
  // child, so it is stopped the way the TUI stops it; this process never owned it.
  if (launchMode === 'production-entry') {
    if (runtimeSpawned) await productionEntry.stopProductionRuntime().catch(() => {});
  } else {
    if (!exit && runtimeSpawned) child.kill();
    if (runtimeSpawned) await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(3000)]);
  }
  // Physical final records: a run begun between the last poll and teardown is
  // still enumerated here (safe filenames, current attempt runRoot only). The
  // sweep rebuilds from the latest reads, so a vanished file or an enumeration
  // failure becomes an explicit error instead of a stale observed DTO.
  const modelSweep = await collectBridgeRecords();
  const observedHardware = [...new Set(familyTargets.flatMap((target) => Array.isArray(target.hardware) ? target.hardware : []).filter(Boolean))].sort();
  const observedArchitecture = [...new Set(familyTargets.flatMap((target) => Array.isArray(target.architecture) ? target.architecture : []).filter(Boolean))].sort();
  // Only the target the real runner reported enters the stable config; if it was
  // never observed the field stays empty (= unknown, never a declared fallback).
  const observedDevice = familyTargets.find((target) => target.device)?.device || null;
  const observedDriverVersion = familyTargets.find((target) => target.driverVersion)?.driverVersion || null;
  // The final provider model/status/source/version are DERIVED from the frozen
  // pure summary over the retained per-run DTOs. The declared env/configured value
  // stays a separate requested-configuration field and never upgrades the proof.
  const modelObservation = collectModelEvidence();
  const modelSummary = modelObservation.summary;
  const modelObserved = modelSummary.status === 'observed';
  const finalConfig = {
    ...config,
    provider: {
      ...config.provider,
      model: modelObserved ? modelSummary.model : 'unknown',
      modelSource: modelObserved ? 'observed' : 'unknown',
      modelObservationStatus: modelSummary.status,
      modelObservationVersion: modelSummary.schemaVersion,
    },
    hardware: observedHardware,
    architecture: observedArchitecture,
    device: observedDevice,
    driverVersion: observedDriverVersion,
    observedTarget: {
      hardware: observedHardware, architecture: observedArchitecture,
      device: observedDevice, driverVersion: observedDriverVersion,
    },
  };
  const fingerprint = buildConfigFingerprint(finalConfig, { code: codeManifest });
  const timedOut = failure?.code === 'E2E_TIMEOUT';
  const outcome = combineAttemptOutcome({ failure, timedOut, familyOutcomes: summaries.map((item) => item.outcome) });
  terminalOutcome = outcome;
  // An unknown/unconfirmed stop release can never produce a full_success, even if
  // a family otherwise evaluated successfully.
  const stopConfirmed = familyStopReceipts.every((item) => item.confirmed)
    && (teardownStop === null || teardownStop.confirmed === true);
  const fullSuccess = outcome === 'full_success' && !failure && stopConfirmed;
  terminalFullSuccess = fullSuccess;
  const completedFamilies = summaries.filter((item) => item.fullSuccess).map((item) => item.family);
  const unfinishedFamilies = families.filter((family) => !completedFamilies.includes(family));
  const evidence = { runRoot, attemptPath, summaryPath, promptAuditDir, runtimeLog: runtimeLogPath,
    stateFiles: families.map((family) => path.join(runRoot, family + '-state.json')) };
  const terminalAttempt = {
    ...baseAttempt,
    phase: 'terminal',
    status: 'terminal',
    endedAt: new Date().toISOString(),
    outcome,
    fullSuccess,
    runtime: mode,
    config: finalConfig,
    // Never inherit the running attempt's declared provider copy; the terminal
    // provider is the final, summary-derived one.
    provider: finalConfig.provider,
    configFingerprint: fingerprint.fingerprint,
    fingerprintUnknownFields: fingerprint.unknownFields,
    comparable: fingerprint.comparable,
    // Per-run response-model evidence stays at top level, OUTSIDE the config hash
    // (so run/session ids cannot split a same-configuration fingerprint).
    modelObservations: modelObservation.observations,
    modelObservationRequiredRuns: modelObservation.requiredRuns,
    modelObservationSummary: modelSummary,
    modelObservationUnboundRuns: modelObservation.unboundRuns,
    // Physical sweep result of the current attempt runRoot: which safe files were
    // discovered and whether directory enumeration itself failed. Audit only; it
    // is outside the config hash and never supplies an identity.
    modelObservationSweep: modelSweep,
    // Requested (env/configured) model labels stay a separate, non-authoritative
    // field: they are never promoted and never enter the config fingerprint.
    declaredModel,
    declaredModelSource,
    // Per-family observation detail (includes the per-run sourceRunId). Kept for
    // audit only; it is deliberately excluded from the config fingerprint.
    observedTargets: familyTargets.map((target) => ({
      family: target.family || null,
      hardware: target.hardware || [], architecture: target.architecture || [],
      device: target.device || null, driverVersion: target.driverVersion || null,
      backend: target.backend || null, sourceRunId: target.sourceRunId || null,
    })),
    completedFamilies,
    unfinishedFamilies,
    familyOutcomes: summaries.map((item) => ({
      family: item.family, outcome: item.outcome, fullSuccess: item.fullSuccess, reasons: item.outcomeReasons,
      missionId: item.missionId, firstRun: item.firstRun, sourceRunId: item.sourceRunId,
      sourceRoundId: item.sourceRoundId, continuedRun: item.continuedRun,
      budgetTerminalAccepted: item.budgetTerminalAccepted, completedCandidates: item.completed.length,
      // The §15.2 verdict, when this invocation is a G-LOCAL-CORE one. The
      // attempt-level `outcome` above stays the attempt vocabulary.
      localCoreOutcome: item.localCore?.outcome ?? null,
    })),
    failure: failure ? { message: failure.message, code: failure.code || null } : null,
    // Explicit study provenance: the condition, the fixed snapshot identity and the
    // real import outcome per family. Null for the unchanged default driver.
    study: studyEnabled ? {
      condition: studyCondition,
      goalPolicyVersion: EXPERIENCE_STUDY_GOAL_POLICY_VERSION,
      snapshot: { path: studySnapshotPath, ...studySnapshotIdentityValue },
      imports: summaries.map((item) => ({ family: item.family, import: item.study?.import ?? null })),
    } : null,
    cleanup: { runtimeSpawned, runtimeExit: exit, artifactsRetained: true, artifactsRoot: runRoot,
      // Teardown evidence: per-family confirmed stop receipts plus the finally
      // stop of a still-owned Mission after an error/timeout. Separate from
      // workflowWritesAfterStart; never a loop advance.
      stopReceipts: familyStopReceipts, teardownStop, teardownWrites },
    evidence,
  };
  await writeFile(runtimeLogPath, logs.join(''));
  await writeFile(attemptPath, JSON.stringify(terminalAttempt, null, 2));
  await writeFile(summaryPath, JSON.stringify({
    schemaVersion: GPU_SUMMARY_SCHEMA_VERSION,
    status: outcome === 'full_success' ? 'passed' : outcome === 'budget_terminal' ? 'budget_terminal' : 'failed',
    outcome,
    fullSuccess,
    runtime: mode,
    config: finalConfig,
    configFingerprint: fingerprint.fingerprint,
    fingerprintUnknownFields: fingerprint.unknownFields,
    comparable: fingerprint.comparable,
    provider: finalConfig.provider,
    families: [...families],
    completedFamilies,
    unfinishedFamilies,
    code: codeManifest,
    attemptPath,
    summaryPath,
    evidence,
    summaries,
    // Same top-level model evidence as the attempt, retained in every branch
    // (success/budget_terminal/failure/timeout) so the ledger can cross-check both.
    modelObservations: modelObservation.observations,
    modelObservationRequiredRuns: modelObservation.requiredRuns,
    modelObservationSummary: modelSummary,
    modelObservationUnboundRuns: modelObservation.unboundRuns,
    modelObservationSweep: modelSweep,
    declaredModel,
    declaredModelSource,
    // Same explicit study provenance as the terminal attempt.
    study: studyEnabled ? {
      condition: studyCondition,
      goalPolicyVersion: EXPERIENCE_STUDY_GOAL_POLICY_VERSION,
      snapshot: { path: studySnapshotPath, ...studySnapshotIdentityValue },
      imports: summaries.map((item) => ({ family: item.family, import: item.study?.import ?? null })),
    } : null,
    // The §15.2 roll-up for a G-LOCAL-CORE invocation: each threshold as its own
    // count, so no single number can stand in for the others. The Mission target
    // being reachable here means an adopted round is a normal result, and the
    // report says so instead of inferring it from the attempt outcome.
    ...(localCore ? {
      missionSet,
      localCoreMissions: families,
      localCoreBatch: summarizeLocalCoreBatch(summaries.map((item) => (
        item.localCore ? { ...item.localCore, family: item.family } : null))),
    } : {}),
    // Teardown evidence retained in every branch (success/budget_terminal/
    // failure/timeout), separate from workflow writes.
    stopReceipts: familyStopReceipts,
    teardownStop,
    teardownWrites,
    failure,
    writes,
  }, null, 2));
}
if (failure) throw new Error(failure.message + '\nArtifacts: ' + runRoot);
console.log(JSON.stringify({ status: terminalOutcome, fullSuccess: terminalFullSuccess, runRoot, summaries }, null, 2));
