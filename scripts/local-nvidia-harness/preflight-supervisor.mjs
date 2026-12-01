// Operator-invoked CPU-only entry; no Mission, provider or GPU command.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { preflightIndependentSupervisor } from '../../client-runtime/windows-job-object.mjs';
const repository = fileURLToPath(new URL('../../', import.meta.url));
const root = path.join(repository, '.tmp-real-agent/supervisor-host-preflight');
await mkdir(root, { recursive: true });
process.env.TEMP = root; process.env.TMP = root;
const result = await preflightIndependentSupervisor({ environment: { OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR: '1' }, tempRoot: root });
const file = path.join(root, `host-${Date.now()}-${process.pid}.json`);
await writeFile(file, JSON.stringify({ ...result, observedAt: new Date().toISOString(), hostCallerPid: process.pid,
  paidProviders: 0, gpuTasks: 0, retirementApplied: false }, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ ready: result.ready, code: result.code || null, evidence: file,
  paidProviders: 0, gpuTasks: 0, retirementApplied: false }));
if (!result.ready) process.exitCode = 2;
