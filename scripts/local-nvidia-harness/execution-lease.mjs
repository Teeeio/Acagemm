// Serialize harness workers in this checkout. Other shared-host workloads are
// outside this lease, which never upgrades measurements to publication evidence.
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertHarnessIdentityNotRetired } from '../../client-runtime/claude-job-loss-retirement.mjs';

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const conflict = message => Object.assign(new Error(message), { code: 'HARNESS_EXECUTOR_BUSY' });
export async function acquireExecutionLease({ directory, identity, recover = false }) {
  await assertHarnessIdentityNotRetired({ directory, identity });
  await mkdir(directory, { recursive: true });
  const leasePath = path.join(directory, 'harness-execution-lease.json');
  const claimPath = path.join(directory, 'harness-execution-claim.json');
  // All workers claim before inspecting/replacing the lease; no check-then-open race.
  await writeFile(claimPath, JSON.stringify({ pid: process.pid, identity }), { flag: 'wx' }).catch(error => {
    if (error.code === 'EEXIST') throw conflict('Another lease claim is active or interrupted; inspect it before resuming.'); throw error;
  });
  try {
    let previous = null;
    try { previous = JSON.parse(await readFile(leasePath, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (previous && (!Number.isSafeInteger(previous.pid) || previous.pid < 1 || alive(previous.pid))) throw conflict('Another harness executor still owns this checkout.');
    if (previous && (!recover || JSON.stringify(previous.identity) !== JSON.stringify(identity))) throw conflict('A previous executor ended without verified release. Only explicit recovery of that same experiment is allowed.');
    const lease = { token: randomUUID(), pid: process.pid, identity, acquiredAt: new Date().toISOString(),
      recoveredFrom: previous ? { token: previous.token, pid: previous.pid, acquiredAt: previous.acquiredAt } : null };
    if (previous) await writeFile(path.join(directory, `harness-lease-recovery-${lease.token}.json`), JSON.stringify(previous, null, 2)+'\n', { flag: 'wx' });
    await writeFile(leasePath, JSON.stringify(lease, null, 2)+'\n', { flag: previous ? 'w' : 'wx' });
    return { ...lease, release: async ({ confirmed }) => {
      if (!confirmed) return false;
      const current = JSON.parse(await readFile(leasePath, 'utf8'));
      if (current.token !== lease.token || current.pid !== process.pid) throw conflict('Executor lease ownership changed.');
      await unlink(leasePath); return true;
    } };
  } finally { await unlink(claimPath); }
}
