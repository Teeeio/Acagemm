// Durable harness accounting only; never imports or writes Runtime state.
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sha256 } from './batch-plan.mjs';

const json = value => JSON.stringify(value, null, 2) + '\n';
const fail = message => Object.assign(new Error(message), { code: 'HARNESS_ACCOUNTING_CONFLICT' });
export async function ensureExecutionClock({ rootDir, identity, wallMs, deadlineMs = Infinity, nowMs = Date.now() }) {
  if (!Number.isSafeInteger(wallMs) || wallMs <= 0 || !Number.isFinite(nowMs)) throw fail('Invalid execution clock.');
  const filename = path.join(rootDir, 'execution-clock.json');
  let clock;
  try { clock = JSON.parse(await readFile(filename, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    clock = { schemaVersion: 'operator-studio.harness-execution-clock/v1', identity,
      startedAt: new Date(nowMs).toISOString(), deadlineAt: new Date(Math.min(nowMs + wallMs, deadlineMs)).toISOString(), wallMs };
    await writeFile(filename, json(clock), { flag: 'wx' });
  }
  if (clock.schemaVersion !== 'operator-studio.harness-execution-clock/v1'
    || JSON.stringify(clock.identity) !== JSON.stringify(identity) || clock.wallMs !== wallMs
    || !Number.isFinite(Date.parse(clock.startedAt)) || !Number.isFinite(Date.parse(clock.deadlineAt))
    || Date.parse(clock.deadlineAt) > Date.parse(clock.startedAt) + wallMs || Date.parse(clock.deadlineAt) > deadlineMs) throw fail('The original execution clock or identity changed.');
  return clock;
}

export async function createExecutionRecords(rootDir) {
  const directory = path.join(rootDir, 'execution');
  await mkdir(directory, { recursive: true });
  const log = path.join(directory, 'events.jsonl');
  const read = async () => {
    let bytes;
    try { bytes = await readFile(log, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    if (Buffer.byteLength(bytes) > 16 * 1024 * 1024 || !bytes.endsWith('\n')) throw fail('Harness journal is incomplete or exceeds its limit.');
    return bytes.trimEnd().split('\n').map(line => JSON.parse(line));
  };
  const append = async event => {
    const bytes = JSON.stringify(event) + '\n';
    if (Buffer.byteLength(bytes) > 128 * 1024) throw fail('Harness journal event exceeds its limit.');
    // fsync intent before an HTTP command. A partial final line fails closed.
    const handle = await open(log, 'a');
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  };
  const exportEvaluation = async evaluation => {
    const bytes = json(evaluation), digest = sha256(bytes);
    const file = path.join(directory, `evaluation-${digest}.json`);
    try { await writeFile(file, bytes, { flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; if (await readFile(file, 'utf8') !== bytes) throw fail('Evaluation artifact identity conflict.'); }
    return { file, sha256: digest };
  };
  const saveResult = async result => {
    const file = path.join(directory, `result-${Date.now()}-${randomUUID()}.json`);
    await writeFile(file, json(result), { flag: 'wx' });
    return file;
  };
  return { read, append, exportEvaluation, saveResult, directory };
}
