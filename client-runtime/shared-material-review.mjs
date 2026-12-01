import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson, contentDigest } from './execution-package-contract.mjs';

const FORMAT = 'operator-studio.shared-material-review/v1';
const DIGEST = /^sha256:[a-f0-9]{64}$/u;
const MAX_ARTIFACT_BYTES = 256 * 1024;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_REVIEW_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const RECORD_FIELDS = ['id', 'version', 'source', 'kind', 'projectId', 'visibility', 'title', 'content', 'scope', 'selectionMetadata', 'knowledgeMetadata', 'feedback', 'author', 'confidence', 'status', 'verification', 'evidence', 'evidenceKey', 'evidenceRefs', 'expiresAt', 'createdAt', 'updatedAt'];
const REQUIRED_RECORD_FIELDS = ['id', 'version', 'source', 'kind', 'projectId', 'visibility', 'title', 'content', 'scope', 'author', 'confidence', 'status', 'verification', 'evidence', 'evidenceKey', 'evidenceRefs', 'expiresAt', 'createdAt', 'updatedAt'];
const invalid = (message) => { throw Object.assign(new Error(message), { code: 'EXPERIENCE_MATERIAL_REVIEW_INVALID', status: 422, retryable: false }); };
const need = (condition, message) => { if (!condition) invalid(message); };
const text = (value, maximum, label) => {
  need(typeof value === 'string' && value.length > 0 && value.length <= maximum && value.trim() === value
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value), label + ' is invalid.');
  return value;
};
const object = (value, keys, label, required = keys) => {
  need(value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value)), label + ' must be a plain object.');
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    need(typeof key === 'string' && !['__proto__', 'constructor', 'prototype'].includes(key)
      && (!keys || keys.includes(key)) && descriptor.enumerable && Object.hasOwn(descriptor, 'value'), label + ' has an unsupported field.');
  }
  need(required.every((key) => Object.hasOwn(value, key)), label + ' is incomplete.');
  return value;
};
const array = (value, maximum, label) => {
  need(Array.isArray(value) && value.length <= maximum, label + ' is invalid.');
  need(Reflect.ownKeys(value).length === value.length + 1, label + ' is not a dense data array.');
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    need(descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value'), label + ' is not a dense data array.');
  }
  return value;
};
const jsonData = (value, depth = 0, visited = new Set(), budget = { count: 0 }) => {
  need(depth <= 32 && ++budget.count <= 32768, 'Review data is too complex.');
  if (value === null || ['boolean', 'string'].includes(typeof value)) return;
  if (typeof value === 'number') { need(Number.isFinite(value), 'Review data contains a nonfinite number.'); return; }
  need(typeof value === 'object' && !visited.has(value), 'Review data must be acyclic JSON.');
  visited.add(value);
  if (Array.isArray(value)) {
    array(value, 32768, 'Review array');
    for (const item of value) jsonData(item, depth + 1, visited, budget);
  } else {
    object(value, null, 'Review object', []);
    for (const item of Object.values(value)) jsonData(item, depth + 1, visited, budget);
  }
  visited.delete(value);
};
const projectedRecord = (record) => {
  jsonData(record);
  object(record, RECORD_FIELDS, 'Reviewed record', REQUIRED_RECORD_FIELDS);
  need(record.visibility === 'shared' && record.status === 'active'
    && ['guidance', 'observation', 'annotation'].includes(record.kind)
    && ['human', 'execution', 'application'].includes(record.source), 'Reviewed record must identify active shared knowledge.');
  text(record.id, 160, 'Record id'); text(record.projectId, 160, 'Record projectId');
  need(Number.isSafeInteger(record.version) && record.version > 0 && record.version <= 2048, 'Record version is invalid.');
  need(Buffer.byteLength(canonicalJson(record)) <= 32768, 'Reviewed record exceeds the byte limit.');
  // IDs, versions and every semantic field remain part of the approval. Only the
  // two backend-generated record clocks may differ on an otherwise exact write.
  return Object.fromEntries(Object.entries(record).filter(([key]) => !['createdAt', 'updatedAt'].includes(key)));
};

export const sharingReviewRecordDigest = (record) => contentDigest(canonicalJson(projectedRecord(record)));

const folded = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
const samePath = (left, right) => folded(left) === folded(right);
const inside = (root, target) => {
  const relative = path.relative(folded(root), folded(target));
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};
const intersects = (left, right) => samePath(left, right) || inside(left, right) || inside(right, left);
const absolutePath = (value, label) => {
  text(value, 32768, label);
  need(!/[\u0000-\u001f\u007f]/u.test(value) && path.isAbsolute(value) && samePath(path.resolve(value), value), label + ' must be canonical and absolute.');
  return value;
};
const sameIdentity = (left, right) => left.dev === right.dev && left.ino === right.ino && left.mode === right.mode;
const sameFile = (left, right) => sameIdentity(left, right) && left.size === right.size
  && left.nlink === 1n && right.nlink === 1n && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;

// Inspect all existing ancestors, including when a future Workspace root is not
// created yet. A missing leaf is not permission to traverse a linked ancestor.
const inspectPath = (value, { directory = false, allowMissing = false } = {}) => {
  absolutePath(value, 'Evidence or Workspace path');
  const anchor = path.parse(value).root;
  const segments = path.relative(anchor, value).split(path.sep).filter(Boolean);
  const result = [];
  let current = anchor;
  for (let index = -1; index < segments.length; index++) {
    if (index >= 0) current = path.join(current, segments[index]);
    let stat;
    try { stat = lstatSync(current, { bigint: true }); }
    catch (error) {
      if (allowMissing && error?.code === 'ENOENT') return { path: value, chain: result, missing: true };
      throw error;
    }
    need(!stat.isSymbolicLink() && samePath(realpathSync.native(current), current), 'Evidence or Workspace path traverses a link or noncanonical ancestor.');
    const last = index === segments.length - 1;
    need(last && !directory ? stat.isFile() && stat.nlink === 1n : stat.isDirectory(), 'Evidence or Workspace path has an unsafe file type.');
    result.push({ path: current, stat });
  }
  return { path: value, chain: result, missing: false };
};
const stablePath = (before, after) => before.path === after.path && before.missing === after.missing
  && before.chain.length === after.chain.length && before.chain.every((item, index) =>
    samePath(item.path, after.chain[index].path) && sameIdentity(item.stat, after.chain[index].stat));
const checkedRead = (file, limit) => {
  const before = inspectPath(file), initial = before.chain.at(-1)?.stat;
  need(initial && initial.size > 0n && initial.size <= BigInt(limit), 'Review file exceeds its byte limit or is empty.');
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  let bytes;
  try {
    const opened = fstatSync(fd, { bigint: true });
    need(opened.isFile() && sameFile(initial, opened), 'Review file changed before reading.');
    bytes = Buffer.alloc(Number(opened.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, length);
      if (count === 0) break;
      length += count;
    }
    const finished = fstatSync(fd, { bigint: true });
    need(length === Number(opened.size) && sameFile(opened, finished), 'Review file changed while reading.');
    bytes = bytes.subarray(0, length);
  } finally { closeSync(fd); }
  const after = inspectPath(file);
  need(stablePath(before, after) && sameFile(initial, after.chain.at(-1).stat), 'Review path changed while reading.');
  return { bytes, pathProof: after };
};
const digest = (value, label) => { need(typeof value === 'string' && DIGEST.test(value), label + ' must be a prefixed SHA-256 digest.'); return value; };
const time = (value, label) => {
  need(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)
    && Number.isFinite(Date.parse(value)), label + ' must be an ISO timestamp.');
  return Date.parse(value);
};
const checkedMaterial = (value) => {
  object(value, ['reference', 'version', 'digest'], 'Raw material', ['reference']);
  text(value.reference, 512, 'Material reference');
  if (Object.hasOwn(value, 'version')) text(value.version, 160, 'Material version');
  if (Object.hasOwn(value, 'digest')) {
    need(typeof value.digest === 'string' && /^(?:sha256:)?[a-f0-9]{64}$/u.test(value.digest), 'Material digest is invalid.');
  }
  return canonicalJson(value);
};
const checkedSnapshot = (value, evidenceRoot, artifactPath) => {
  object(value, ['path', 'bytes', 'sha256'], 'Material snapshot');
  absolutePath(value.path, 'Snapshot path');
  need(inside(evidenceRoot, value.path) && !samePath(value.path, artifactPath), 'Snapshot must be inside evidenceRoot and separate from its review artifact.');
  need(Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= MAX_SNAPSHOT_BYTES, 'Snapshot byte count is invalid.');
  digest(value.sha256, 'Snapshot SHA-256');
};
const readManifest = (artifactPath, artifactDigest, evidenceRoot) => {
  const rootProof = inspectPath(evidenceRoot, { directory: true });
  const { bytes, pathProof } = checkedRead(artifactPath, MAX_ARTIFACT_BYTES);
  need(contentDigest(bytes) === artifactDigest, 'Review artifact SHA-256 differs from host selection.');
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  jsonData(manifest);
  object(manifest, ['schemaVersion', 'reviewer', 'reviewedAt', 'expiresAt', 'packets'], 'Review manifest');
  need(manifest.schemaVersion === FORMAT, 'Review manifest schema is unsupported.');
  text(manifest.reviewer, 200, 'Reviewer');
  const reviewedAt = time(manifest.reviewedAt, 'Review time'), expiresAt = time(manifest.expiresAt, 'Review expiry');
  need(expiresAt > reviewedAt && expiresAt - reviewedAt <= MAX_REVIEW_AGE_MS, 'Review validity interval is invalid.');
  array(manifest.packets, 64, 'Review packets');
  const packetDigests = new Set();
  for (const packet of manifest.packets) {
    object(packet, ['record', 'recordDigest', 'materials'], 'Review packet');
    digest(packet.recordDigest, 'Reviewed record digest');
    need(sharingReviewRecordDigest(packet.record) === packet.recordDigest && !packetDigests.has(packet.recordDigest), 'Review packet record identity is invalid or repeated.');
    packetDigests.add(packet.recordDigest);
    array(packet.materials, 128, 'Reviewed materials');
    const materials = new Set();
    for (const entry of packet.materials) {
      object(entry, ['material', 'disclosure', 'sourceSnapshot', 'rightsSnapshot', 'reviewBasis'], 'Reviewed material');
      const key = checkedMaterial(entry.material);
      need(!materials.has(key), 'Reviewed material is duplicated.'); materials.add(key);
      need(['public-original', 'public-sanitized-excerpt'].includes(entry.disclosure), 'Private or unknown material is not approved for sharing.');
      checkedSnapshot(entry.sourceSnapshot, evidenceRoot, artifactPath);
      checkedSnapshot(entry.rightsSnapshot, evidenceRoot, artifactPath);
      text(entry.reviewBasis, 2000, 'Material review basis');
    }
  }
  need(stablePath(rootProof, inspectPath(evidenceRoot, { directory: true })), 'Review evidence root changed.');
  return { manifest, reviewedAt, expiresAt, rootProof, pathProof };
};
const workspaceProofs = (readWorkspaceRoots, evidenceRoot) => {
  const roots = readWorkspaceRoots();
  array(roots, 4096, 'Workspace roots');
  return roots.map((root) => {
    absolutePath(root, 'Workspace root');
    need(!intersects(evidenceRoot, root), 'Review evidence intersects an Agent Workspace.');
    return inspectPath(root, { directory: true, allowMissing: true });
  }).sort((left, right) => folded(left.path).localeCompare(folded(right.path)));
};

/** Host-only, read-only adapter for Experience Service's synchronous review port. */
export const createSharedMaterialReview = ({ artifactPath, artifactSha256, evidenceRoot, readWorkspaceRoots, now = Date.now } = {}) => {
  if (artifactPath === undefined && artifactSha256 === undefined) return undefined;
  try {
    absolutePath(evidenceRoot, 'Evidence root'); absolutePath(artifactPath, 'Review artifact path');
    need(inside(evidenceRoot, artifactPath), 'Review artifact must be inside evidenceRoot.');
    need(typeof artifactSha256 === 'string' && /^(?:sha256:)?[a-f0-9]{64}$/u.test(artifactSha256), 'Host-selected review SHA-256 is invalid.');
    need(typeof readWorkspaceRoots === 'function' && typeof now === 'function', 'Review ports must be synchronous functions.');
    const artifactDigest = artifactSha256.startsWith('sha256:') ? artifactSha256 : 'sha256:' + artifactSha256;
    // Startup checks only the selected attachment. Storage bootstrap may not yet
    // have created the state snapshot; live Workspace/time checks occur below.
    readManifest(artifactPath, artifactDigest, evidenceRoot);
    return (input) => {
      try {
        object(input, ['record', 'materials'], 'Review request');
        const requestedDigest = sharingReviewRecordDigest(input.record);
        array(input.materials, 128, 'Requested materials');
        const requestedMaterials = input.materials.map(checkedMaterial);
        need(new Set(requestedMaterials).size === requestedMaterials.length, 'Requested material is repeated.');
        requestedMaterials.sort();
        const workspacesBefore = workspaceProofs(readWorkspaceRoots, evidenceRoot);
        const review = readManifest(artifactPath, artifactDigest, evidenceRoot);
        const currentTime = now();
        need(typeof currentTime === 'number' && Number.isFinite(currentTime)
          && review.reviewedAt <= currentTime + 5000 && currentTime < review.expiresAt, 'Review is not currently valid.');
        const packet = review.manifest.packets.find((item) => item.recordDigest === requestedDigest);
        need(packet && canonicalJson(projectedRecord(packet.record)) === canonicalJson(projectedRecord(input.record)), 'No exact reviewed record exists.');
        const reviewedMaterials = packet.materials.map((entry) => checkedMaterial(entry.material)).sort();
        need(canonicalJson(requestedMaterials) === canonicalJson(reviewedMaterials), 'Reviewed material closure differs from the domain closure.');
        const snapshotProofs = [];
        for (const entry of packet.materials) {
          for (const [role, snapshot] of [['source', entry.sourceSnapshot], ['rights', entry.rightsSnapshot]]) {
            const observed = checkedRead(snapshot.path, MAX_SNAPSHOT_BYTES);
            need(observed.bytes.length === snapshot.bytes && contentDigest(observed.bytes) === snapshot.sha256, 'Material or rights snapshot changed.');
            if (role === 'source' && entry.material.digest !== undefined) {
              const expected = entry.material.digest.startsWith('sha256:') ? entry.material.digest : 'sha256:' + entry.material.digest;
              need(contentDigest(observed.bytes) === expected, 'Material digest differs from original snapshot bytes.');
            }
            snapshotProofs.push(observed.pathProof);
          }
        }
        // Recheck selected bytes and all path identities after snapshot reads.
        // Approval never survives revocation, namespace movement or a new
        // Workspace that overlaps these host evidence files.
        const finalArtifact = checkedRead(artifactPath, MAX_ARTIFACT_BYTES);
        need(contentDigest(finalArtifact.bytes) === artifactDigest && stablePath(review.pathProof, finalArtifact.pathProof)
          && stablePath(review.rootProof, inspectPath(evidenceRoot, { directory: true })), 'Review attachment changed during verification.');
        for (const proof of snapshotProofs) {
          const after = inspectPath(proof.path);
          need(stablePath(proof, after) && sameFile(proof.chain.at(-1).stat, after.chain.at(-1).stat), 'Snapshot changed during verification.');
        }
        const workspacesAfter = workspaceProofs(readWorkspaceRoots, evidenceRoot);
        need(workspacesBefore.length === workspacesAfter.length && workspacesBefore.every((proof, index) => stablePath(proof, workspacesAfter[index])), 'Workspace catalog changed during verification.');
        const finalTime = now();
        need(typeof finalTime === 'number' && Number.isFinite(finalTime) && finalTime >= currentTime
          && review.reviewedAt <= finalTime + 5000 && finalTime < review.expiresAt, 'Review expired or clock became uncertain.');
        return true;
      } catch { return false; }
    };
  } catch (error) {
    if (error?.code === 'EXPERIENCE_MATERIAL_REVIEW_INVALID') throw error;
    invalid('Host-selected shared material review is unavailable or invalid.');
  }
};
