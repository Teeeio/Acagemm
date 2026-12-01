import { open, lstat, readFile, readlink, stat } from 'node:fs/promises';
import path from 'node:path';
import { fail, PROTOCOL } from './protocol.mjs';
const OWNER = 'operator-studio.ascend-worker-owner/v2';
export const validateOwner = (owner, config, configDigest) => {
  if (!owner || owner.schema !== OWNER || owner.protocol !== PROTOCOL || owner.configDigest !== configDigest
    || owner.workerId !== config.workerId || owner.controllerId !== config.controllerId
    || owner.containerId !== config.container.id || owner.image !== config.container.image
    || owner.projectRoot !== config.projectRoot || !Number.isFinite(Date.parse(owner.createdAt)))
    throw fail('ASCEND_REMOTE_OWNER_MISMATCH', 'Persisted owner does not match this exact deployment; no reset or adoption.');
  return owner;
};
export const readOwner = async (file, config, configDigest) => {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 8192 || info.uid !== config.uid || (info.mode & 0o077))
      throw fail('ASCEND_REMOTE_OWNER_UNSAFE', 'Owner must be one private bounded regular file.');
    return validateOwner(JSON.parse(await readFile(file, 'utf8')), config, configDigest);
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};
export const ensureOwner = async ({ config, configDigest, paths }) => {
  const file = path.join(paths.worker, 'worker-owner.json');
  const previous = await readOwner(file, config, configDigest);
  if (previous) return previous;
  const owner = { schema:OWNER, protocol:PROTOCOL, configDigest, workerId:config.workerId,
    controllerId:config.controllerId, containerId:config.container.id, image:config.container.image,
    projectRoot:config.projectRoot, createdAt:new Date().toISOString() };
  const fd = await open(file, 'wx', 0o600); // Concurrent initialization fails closed.
  try { await fd.writeFile(JSON.stringify(owner)+'\n'); await fd.sync(); } finally { await fd.close(); }
  if (process.platform === 'linux') { const d = await open(paths.worker,'r'); try { await d.sync(); } finally { await d.close(); } }
  return owner;
};
export const validateLockProof = ({ fdinfo, fdPath, lockPath, inode, fdInode, pid }) => {
  const escapedPid = String(pid);
  const line = fdinfo.split('\n').find(v => /^lock:\s+\d+:\s+(?:FLOCK|POSIX)\s+ADVISORY\s+WRITE\s+/.test(v));
  const parts = line?.trim().split(/\s+/);
  if (fdPath !== lockPath || String(inode) !== String(fdInode) || !parts
    || parts[5] !== escapedPid || parts[6]?.split(':').at(-1) !== String(inode)
    || parts[7] !== '0' || parts[8] !== 'EOF')
    throw fail('ASCEND_STDIO_LOCK_REQUIRED', 'Exclusive whole-file process lock could not be verified; no channel admitted.');
};
export const assertChannelLock = async (paths, rawFd) => {
  if (process.platform !== 'linux' || (!/^\d+$/.test(String(rawFd || '')) || Number(rawFd) < 3))
    throw fail('ASCEND_STDIO_LOCK_REQUIRED', 'Linux inherited lock descriptor required.');
  const file = path.join(paths.worker, 'stdio.lock'), fdPath = '/proc/self/fd/' + rawFd;
  const [info, fdInfo, target, content] = await Promise.all([
    lstat(file, { bigint:true }), stat(fdPath, { bigint:true }), readlink(fdPath), readFile('/proc/self/fdinfo/' + rawFd,'utf8')]);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n || (Number(info.mode)&0o077))
    throw fail('ASCEND_STDIO_LOCK_REQUIRED', 'Unsafe channel lock file.');
  validateLockProof({ fdinfo:content, fdPath:target, lockPath:file, inode:info.ino, fdInode:fdInfo.ino, pid:process.pid });
};
