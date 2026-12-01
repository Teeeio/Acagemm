// Sequential launcher of the production API driver, never a second workflow.
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inspectBatch, repository } from './batch-plan.mjs';
import { ensureExecutionClock } from './execution-records.mjs';
import { batchOutcomeCanContinue } from './drive-experiment.mjs';

const batch = await inspectBatch(path.resolve(process.argv[2]));
const clock = await ensureExecutionClock({ rootDir: batch.rootDir,
  identity: { batchId: batch.batchId, sourceDigest: batch.source.digest, taskSetDigest: batch.taskSetDigest }, wallMs: batch.budget.wallMs });
const output = path.join(batch.rootDir, 'execution'); await mkdir(output, { recursive: true });
const report = { schemaVersion: 'operator-studio.harness-batch-execution/v1', batchId: batch.batchId,
  sourceDigest: batch.source.digest, taskSetDigest: batch.taskSetDigest, clock, startedAt: new Date().toISOString(),
  status: 'running', items: [], publicationEvidence: false };
let interrupted = false, activeChild = null;
process.once('SIGINT', () => { interrupted = true; activeChild?.kill('SIGTERM'); });
process.once('SIGTERM', () => { interrupted = true; activeChild?.kill('SIGTERM'); });
try {
  for (const item of batch.items) {
    if (interrupted || Date.now() >= Date.parse(clock.deadlineAt)) { report.status = interrupted ? 'interrupted' : 'batch_deadline'; break; }
    await inspectBatch(batch.rootDir);
    const directory = path.join(item.rootDir, 'execution');
    const names = await readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const previous = (await Promise.all(names.filter(name => /^result-.*\.json$/.test(name)).map(name => readFile(path.join(directory, name), 'utf8').then(JSON.parse))))
      .sort((a, b) => a.completedAt.localeCompare(b.completedAt)).at(-1);
    if (previous) {
      if (previous.manifestDigest !== item.manifestDigest || previous.systemSourceDigest !== batch.source.digest) throw new Error('Stored execution result identity mismatch.');
      // Failed samples are retained, never silently replaced with a fresh attempt.
      report.items.push({ experimentId: item.experimentId, taskId: item.taskId, result: previous, reusedRecordedOutcome: true });
      if (!batchOutcomeCanContinue(previous)) { report.status = 'attention_required'; break; }
      continue;
    }
    const logPath = path.join(output, `${item.experimentId}-${Date.now()}.log`);
    const stream = createWriteStream(logPath, { flags: 'wx' });
    const remaining = Math.min(batch.config.budgets.missionWallMs, Date.parse(clock.deadlineAt) - Date.now());
    const child = spawn(process.execPath, ['scripts/local-nvidia-harness/run-experiment.mjs', batch.rootDir, item.experimentId], {
      cwd: repository, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChild = child;
    let forced = false, tail = '';
    child.stdout.on('data', bytes => { stream.write(bytes); tail = (tail + bytes).slice(-65536); });
    child.stderr.on('data', bytes => stream.write(bytes));
    const stopTimer = setTimeout(() => child.kill('SIGTERM'), remaining + 30000);
    const killTimer = setTimeout(() => { forced = true; child.kill('SIGKILL'); }, remaining + 60000);
    let exit;
    try { exit = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve({ code, signal })); }); }
    finally { clearTimeout(stopTimer); clearTimeout(killTimer); activeChild = null; await new Promise(resolve => stream.end(resolve)); }
    const summary = tail.trim().split(/\r?\n/).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(value => value?.report).at(-1);
    const result = summary ? JSON.parse(await readFile(summary.report, 'utf8')) : null;
    report.items.push({ experimentId: item.experimentId, taskId: item.taskId, exit, forced, log: logPath, result });
    console.log(JSON.stringify({ taskId: item.taskId, status: result?.status || 'outcome_unknown', error: result?.error?.code || null }));
    if (forced || exit.code !== 0 || !batchOutcomeCanContinue(result)
      || result.manifestDigest !== item.manifestDigest || result.systemSourceDigest !== batch.source.digest) {
      report.status = 'attention_required'; break;
    }
  }
  if (report.status === 'running') report.status = report.items.length === batch.items.length ? 'ended' : 'incomplete';
} catch (error) {
  report.status = 'failed'; report.error = { code: error.code || null, message: error.message }; process.exitCode = 1;
} finally {
  report.completedAt = new Date().toISOString();
  const filename = path.join(output, `batch-result-${Date.now()}.json`);
  await writeFile(filename, JSON.stringify(report, null, 2)+'\n', { flag: 'wx' });
  if (report.status !== 'ended') process.exitCode = 1;
  console.log(JSON.stringify({ batchId: batch.batchId, status: report.status, recordedItems: report.items.length, report: filename }));
}
