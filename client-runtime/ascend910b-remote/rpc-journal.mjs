import { mkdir, open, readFile, lstat, realpath, rename } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { canonicalJson } from '../execution-package-contract.mjs';
import { PROTOCOL, MAX_BYTES, identity, methodSpec, object, fail } from './protocol.mjs';
const sha = v => 'sha256:' + createHash('sha256').update(canonicalJson(v)).digest('hex');
const optionalRead = async file => {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > MAX_BYTES + 4096) throw fail('ASCEND_RPC_RECORD_UNSAFE', 'Unsafe RPC journal record.');
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};
const exclusiveWrite = async (file, value) => {
  const fd = await open(file, 'wx', 0o600);
  try { await fd.writeFile(JSON.stringify(value)); await fd.sync(); } finally { await fd.close(); }
};
const syncDir = async directory => {
  // Native Linux fsync is required for crash-durable admission; Windows is a CPU test seam.
  if (process.platform !== 'linux') return;
  const fd = await open(directory, 'r'); try { await fd.sync(); } finally { await fd.close(); }
};
export const createRpcJournal = ({ root, workerId, controllerId, maxBytes = MAX_BYTES } = {}) => {
  const response = (request, error) => ({ protocol: PROTOCOL, workerId, controllerId,
    callId: request.callId, method: request.method, ok: false, error: {
      code: String(error.code || 'ASCEND_REMOTE_WORKER_FAILED').slice(0,128),
      message: String(error.message || 'Worker failed.').slice(0,2048),
      details: { effectUnknown: error.code === 'ASCEND_RPC_OUTCOME_UNKNOWN' },
    } });
  return Object.freeze({ async dispatch(request, execute) {
    if (!identity(request?.callId) || request.workerId !== workerId || request.controllerId !== controllerId
      || request.protocol !== PROTOCOL || !methodSpec(request.method)) throw fail('ASCEND_REMOTE_IDENTITY_MISMATCH', 'Journal identity mismatch.');
    const spec = methodSpec(request.method);
    if (!Array.isArray(request.args) || request.args.length !== spec.arity) throw fail('ASCEND_REMOTE_OPERATION_INVALID', 'Wrong argument count.');
    if (request.method === 'submit' && (!identity(request.args[0]?.requestId) || !identity(request.args[0]?.missionId)))
      throw fail('ASCEND_REMOTE_REQUEST_ID_REQUIRED', 'Durable submit requires original requestId and Mission identity.');
    const call = async () => {
      try {
        const value = await execute();
        if (Buffer.byteLength(JSON.stringify(value)) > maxBytes) throw fail('ASCEND_STDIO_FRAME_LIMIT', 'RPC response too large; reconcile original effect.');
        return value;
      } catch (error) { return response(request, error); }
    };
    if (!spec.effect) return call(); // Queries do not create/repair journal or task state.
    try { await mkdir(root, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const info = await lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(root) !== path.resolve(root)) throw fail('ASCEND_RPC_RECORD_UNSAFE', 'Unsafe RPC journal root.');
    const intentPath = path.join(root, request.callId + '.intent.json');
    const replyPath = path.join(root, request.callId + '.reply.json');
    const requestDigest = sha(request), previous = await optionalRead(intentPath);
    if (previous) {
      if (previous.requestDigest !== requestDigest || previous.workerId !== workerId || previous.controllerId !== controllerId)
        throw fail('ASCEND_RPC_REPLAY_CONFLICT', 'Call identity was used for different bytes.');
      const priorReply = await optionalRead(replyPath);
      if (priorReply?.requestDigest === requestDigest && object(priorReply.response)) return priorReply.response;
      return response(request, fail('ASCEND_RPC_OUTCOME_UNKNOWN', 'Unsettled durable RPC. Reconcile original requestId/task; never replay this effect.'));
    }
    await exclusiveWrite(intentPath, { schema:'operator-studio.ascend-rpc/v1', workerId, controllerId,
      callId:request.callId, method:request.method, requestDigest,
      requestId:request.method === 'submit' ? request.args[0].requestId : null,
      missionId:request.method === 'submit' ? request.args[0].missionId : null,
      startedAt:new Date().toISOString(), outcome:'unknown' });
    await syncDir(root);
    const value = await call();
    const temp = replyPath + '.' + randomUUID() + '.tmp';
    await exclusiveWrite(temp, { requestDigest, response:value });
    await rename(temp, replyPath); await syncDir(root);
    return value;
  } });
};
