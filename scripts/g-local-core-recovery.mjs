// Batch recovery admission and durable transitions. No provider, GPU or scoring rules.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const RECOVERY_SCHEMA = 'operator-studio.g-local-core-recovery/v1';
const invalid = (message, code = 'G_LOCAL_RESUME_INVALID') => Object.assign(new Error(message), { code });
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const platformMissionId = value => typeof value === 'string' && value.trim().length > 0;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const copy = value => JSON.parse(JSON.stringify(value));
const absent = async filename => {
  try { return await lstat(filename); }
  catch (error) { if (error.code === 'ENOENT') return null; throw invalid(`Cannot inspect batch evidence: ${error.code}`); }
};

// Starting at parse().root avoids appending the Windows drive twice. Only an
// actual missing component may terminate a check for a not-yet-created path.
const noLinks = async (filename, allowMissing = false) => {
  const absolute = path.resolve(filename), root = path.parse(absolute).root;
  let cursor = root;
  for (const part of path.relative(root, absolute).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    const info = await absent(cursor);
    if (!info) { if (allowMissing) return; throw invalid('Evidence path does not exist'); }
    if (info.isSymbolicLink()) throw invalid('Symbolic links and junctions cannot bind batch evidence');
  }
};
const directoryEntries = async filename => {
  const info = await absent(filename);
  if (!info) return [];
  if (!info.isDirectory() || info.isSymbolicLink()) throw invalid('Expected an ordinary batch directory');
  try { return await readdir(filename); }
  catch (error) { throw invalid(`Cannot list batch directory: ${error.code}`); }
};
const validExit = (code, signal) => (Number.isSafeInteger(code) && code >= 0 && signal === null)
  || (code === null && typeof signal === 'string' && signal.length > 0);

// Stable summary-derived fields are shared by initial result construction and
// resume validation. Diagnostic logs are intentionally not reinterpreted here.
export const recoveryResultFields = (summary, exitCode) => ({
  attemptOutcome: summary?.outcome ?? null,
  fullSuccess: summary?.fullSuccess ?? null,
  failure: summary?.failure?.message ?? (exitCode === 0 ? null : `child exited ${exitCode}`),
  verdict: summary?.summaries?.[0]?.localCore ?? null,
  modelObservation: summary?.modelObservationSummary ?? null,
  observedTarget: summary?.config?.observedTarget ?? null,
});
const validateResultFields = (result, summary) => {
  for (const [key, expected] of Object.entries(recoveryResultFields(summary, result.exitCode))) {
    if (!isDeepStrictEqual(result[key], expected)) throw invalid(`Settled result conflicts with summary: ${key}`);
  }
};

/** Validate the real exit and exact summary before any result can settle. */
export async function recoveryEvidence(plan, mission, runRoot, exit) {
  const signal = exit?.signal ?? null;
  if (!validExit(exit?.code, signal)) throw invalid('Invocation has no trustworthy exit receipt');
  const failed = exit.code !== 0 || signal !== null;
  if (runRoot === null) {
    if (!failed) throw invalid('Successful invocation has no retained evidence');
    return { summary: null, summarySha256: null };
  }
  if (typeof runRoot !== 'string' || !path.isAbsolute(runRoot)) throw invalid('Evidence runRoot must be absolute');
  const rel = path.relative(path.resolve(plan.runsDir), path.resolve(runRoot));
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
    throw invalid('Evidence runRoot is outside this batch runs directory');
  await noLinks(runRoot);
  if (!(await absent(runRoot))?.isDirectory()) throw invalid('Evidence runRoot must be a directory');
  const filename = path.join(runRoot, 'summary.json');
  await noLinks(filename, true);
  const info = await absent(filename);
  if (!info) {
    if (!failed) throw invalid('Successful invocation has no summary');
    return { summary: null, summarySha256: null };
  }
  if (!info.isFile()) throw invalid('Summary must be a regular file');
  let bytes, summary;
  try { bytes = await readFile(filename); summary = JSON.parse(bytes.toString('utf8')); }
  catch (error) { throw invalid(`Cannot decode summary: ${error.code || error.name}`); }
  if (!record(summary) || !isDeepStrictEqual(summary.families, [mission.id]) || !Array.isArray(summary.summaries))
    throw invalid('Summary identity or structure does not match the Mission');
  // Two id namespaces meet here. `families`/`family` are batch-scoped ids (`affine@32x256`)
  // and are the identity binding. `localCore.missionId` is the platform-created Mission id
  // (`MIS_…`) the driver mints at run time; the batch plan cannot know it in advance, so only
  // its shape is checked. Comparing the two directly rejected every real summary — the
  // fixture had reused the family id, so no test could see it.
  for (const item of summary.summaries) {
    if (!record(item) || (Object.hasOwn(item, 'family') && item.family !== mission.id)
      || (item.localCore != null && (!record(item.localCore)
        || (Object.hasOwn(item.localCore, 'missionId') && !platformMissionId(item.localCore.missionId)))))
      throw invalid('Summary entry belongs to another Mission');
  }
  return { summary, summarySha256: sha(bytes) };
}

/** Own the lock through reporting; only this call may remove its own lock. */
export async function withBatchRecovery(input, driver, run) {
  const plan = copy({ ...input, root: path.resolve(input.root), batchRoot: path.resolve(input.batchRoot),
    runsDir: path.resolve(input.runsDir), runtime: input.runtime || process.env.E2E_AGENT_RUNTIME || 'claude-code' });
  if (path.resolve(plan.batchRoot, 'runs') !== plan.runsDir) throw invalid('runsDir does not belong to batchRoot');
  if (!plan.missions.length || new Set(plan.missions.map(m => m.id)).size !== plan.missions.length)
    throw invalid('Duplicate or empty Mission identities');
  const identity = copy({ root: plan.root, driver, missionSet: 'g-local-core', launchMode: 'production-entry',
    runtime: plan.runtime, perMissionBudgetMs: plan.budgetMs, missions: plan.missions, thresholds: plan.thresholds });
  await noLinks(plan.batchRoot, true); await mkdir(plan.batchRoot, { recursive: true }); await noLinks(plan.batchRoot);
  const lockPath = path.join(plan.batchRoot, '.batch-run.lock');
  let lock;
  try { lock = await open(lockPath, 'wx'); }
  catch (error) { throw invalid(`Cannot acquire batch lock: ${error.code}`, error.code === 'EEXIST' ? 'G_LOCAL_BATCH_BUSY' : 'G_LOCAL_RESUME_INVALID'); }
  const owned = await lock.stat();
  try {
    const ledgerPath = path.join(plan.batchRoot, 'batch.json');
    let entries = {}, originalLedger = {};
    if (plan.resume) {
      await noLinks(ledgerPath, true);
      if (!await absent(ledgerPath)) throw invalid('Resume requires an existing recovery ledger', 'G_LOCAL_RESUME_LEGACY');
      try { originalLedger = JSON.parse(await readFile(ledgerPath, 'utf8')); }
      catch (error) { throw invalid(`Cannot read recovery ledger: ${error.code || error.name}`); }
      if (!record(originalLedger)) throw invalid('Ledger must be an object');
      const recovery = originalLedger.recovery;
      if (recovery === undefined) throw invalid('Legacy evidence is not execution-authoritative', 'G_LOCAL_RESUME_LEGACY');
      if (!record(recovery) || recovery.schemaVersion !== RECOVERY_SCHEMA || !record(recovery.identity) || !record(recovery.entries))
        throw invalid('Invalid recovery schema or shape');
      if (!isDeepStrictEqual(identity, recovery.identity)) throw invalid('Recovery identity changed', 'G_LOCAL_RESUME_IDENTITY_MISMATCH');
      entries = copy(recovery.entries);
      const ids = new Set(plan.missions.map(m => m.id));
      if (Object.keys(entries).some(id => !ids.has(id))) throw invalid('Recovery contains an unexpected Mission');
      // Validate every entry before any write or invocation, preserving all old
      // settlements in memory and on disk during continuation of later Missions.
      for (const mission of plan.missions) {
        const entry = entries[mission.id];
        if (entry === undefined) {
          const directory = path.join(plan.runsDir, mission.id.replace(/[^A-Za-z0-9._-]/gu, '_'));
          await noLinks(directory, true);
          if (await absent(directory)) throw invalid('Mission has orphan execution evidence', 'G_LOCAL_RESUME_UNSETTLED');
          continue;
        }
        if (!record(entry) || !['started', 'settled'].includes(entry.state)) throw invalid('Invalid recovery entry');
        if (entry.state === 'started') throw invalid('Mission execution has not settled', 'G_LOCAL_RESUME_UNSETTLED');
        const result = entry.result;
        if (!record(result) || result.missionId !== mission.id || result.family !== mission.family || result.headroom !== mission.headroom
          || !(entry.summarySha256 === null || (typeof entry.summarySha256 === 'string' && /^[a-f0-9]{64}$/u.test(entry.summarySha256))))
          throw invalid('Invalid settled result identity or digest');
        const evidence = await recoveryEvidence(plan, mission, result.runRoot, { code: result.exitCode, signal: result.signal });
        if (evidence.summarySha256 !== entry.summarySha256) throw invalid('Settled summary changed or disappeared');
        validateResultFields(result, evidence.summary);
      }
      if (!Array.isArray(originalLedger.results)) throw invalid('Ledger results are invalid');
      const resultIds = new Set();
      for (const result of originalLedger.results) {
        if (!record(result) || resultIds.has(result.missionId) || entries[result.missionId]?.state !== 'settled'
          || !isDeepStrictEqual(entries[result.missionId].result, result)) throw invalid('Conflicting or duplicate ledger results');
        resultIds.add(result.missionId);
      }
      if (Object.values(entries).filter(e => e.state === 'settled').length !== resultIds.size)
        throw invalid('Missing settled result in ledger');
    } else {
      if (await absent(ledgerPath) || (await directoryEntries(plan.runsDir)).length)
        throw invalid('Fresh execution would overwrite batch evidence', 'G_LOCAL_BATCH_EXISTS');
    }
    await noLinks(plan.runsDir, true); await mkdir(plan.runsDir, { recursive: true }); await noLinks(plan.runsDir);
    const persist = async () => {
      const value = { ...originalLedger, schemaVersion: plan.schemaVersion, batchRoot: plan.batchRoot,
        driver, missionSet: 'g-local-core', launchMode: 'production-entry', perMissionBudgetMs: plan.budgetMs,
        requested: plan.missions.map(m => m.id), fullGate: plan.full, thresholds: plan.thresholds,
        results: plan.missions.filter(m => entries[m.id]?.state === 'settled').map(m => entries[m.id].result),
        recovery: { schemaVersion: RECOVERY_SCHEMA, identity, entries } };
      const temporary = path.join(plan.batchRoot, `.batch.${randomUUID()}.tmp`);
      const file = await open(temporary, 'wx');
      try {
        try { await file.writeFile(JSON.stringify(value, null, 2)); await file.sync(); }
        finally { await file.close(); }
        await noLinks(ledgerPath, true); await rename(temporary, ledgerPath);
      }
      finally { try { await unlink(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    };
    if (!plan.resume) await persist();
    return await run({ plan, reused: new Map(Object.entries(entries).map(([id, e]) => [id, copy(e.result)])),
      start: async mission => {
        if (Object.hasOwn(entries, mission.id)) throw invalid('Mission already has an execution intent');
        entries[mission.id] = { state: 'started' }; await persist();
      },
      settle: async (mission, result, evidence) => {
        if (entries[mission.id]?.state !== 'started') throw invalid('Mission has no durable start');
        const checked = await recoveryEvidence(plan, mission, result.runRoot, { code: result.exitCode, signal: result.signal });
        if (checked.summarySha256 !== evidence.summarySha256) throw invalid('Summary changed before settlement');
        validateResultFields(result, checked.summary);
        entries[mission.id] = { state: 'settled', result: copy(result), summarySha256: checked.summarySha256 }; await persist();
      } });
  } finally {
    try {
      const current = await lstat(lockPath);
      if (current.dev !== owned.dev || current.ino !== owned.ino || current.isSymbolicLink())
        throw invalid('Batch lock ownership changed');
      await lock.close(); await unlink(lockPath);
    } finally { await lock.close(); }
  }
}
