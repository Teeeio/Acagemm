import { canonicalJson, contentDigest } from '../execution-package-contract.mjs';

export const SOURCE_OBSERVATION_SCHEMA = 'operator-studio.candidate-source-observation/v1';
const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_FILES = 32;
const digest = value => typeof value === 'string' && /^(sha256:)?[a-f0-9]{64}$/.test(value);

// Narrow lexical admission feature, not a parser or equivalence proof. Strings,
// indentation and executable line boundaries stay intact. Ambiguity keeps bytes.
export function pythonCommentFeature(source) {
  const text = source.replaceAll('\r\n', '\n');
  let output = '', line = '', quote = null, triple = false, formatted = false, braces = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      line += ch;
      if (ch === '\\') { if (i + 1 < text.length) line += text[++i]; continue; }
      if (formatted) {
        if (ch === '{') braces += 1;
        if (ch === '}') braces = Math.max(0, braces - 1);
        if (braces && (ch === '\'' || ch === '"' || ch === '#')) return null;
      }
      if (ch === quote && (!triple || text.slice(i, i + 3) === quote.repeat(3))) {
        if (triple) { line += text.slice(i + 1, i + 3); i += 2; }
        quote = null;
      }
      if (ch === '\n') { output += line; line = ''; }
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const prefix = line.match(/([A-Za-z]+)$/)?.[1] || '';
      if (/t/i.test(prefix) && /^[rbuftRBUFT]+$/.test(prefix)) return null;
      formatted = /f/i.test(prefix) && /^[rbufRBUF]+$/.test(prefix);
      braces = 0; quote = ch; triple = text.slice(i, i + 3) === ch.repeat(3);
      line += triple ? ch.repeat(3) : ch;
      if (triple) i += 2;
    } else if (ch === '#') {
      const end = text.indexOf('\n', i);
      const comment = text.slice(i, end < 0 ? text.length : end);
      // Encoding/shebang/tool directives remain source differences.
      if (/^#!|coding\s*[:=]|^#\s*(?:type:|noqa|pragma|cython:)/i.test(comment)) line += comment;
      i = end < 0 ? text.length : end - 1;
    } else if (ch === '\n') {
      if (line.trim()) output += line.trimEnd() + '\n';
      line = '';
    } else line += ch;
  }
  if (quote || braces) return null;
  if (line.trim()) output += line.trimEnd() + '\n';
  return output;
}

// Literal source excerpts, not inferred launch configuration or runtime coverage.
function configurationExcerpts(source) {
  const lines = source.split(/\r?\n/), selected = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*#/.test(lines[i])) continue;
    if (/\b(?:num_warps|num_stages|BLOCK_[MNK]|_TUNE|_NUM_WARPS|_NUM_STAGES)\b|^\s*\([^)]*\d[^)]*\)\s*:/.test(lines[i])) {
      for (let j = Math.max(0, i - 1); j <= Math.min(lines.length - 1, i + 2); j += 1) selected.add(j);
    }
  }
  const result = []; let bytes = 0;
  for (const index of [...selected].sort((a, b) => a - b)) {
    if (/^\s*#/.test(lines[index]) || !lines[index].trim()) continue;
    const item = { line: index + 1, text: lines[index].slice(0, 320), truncated: lines[index].length > 320 };
    const size = Buffer.byteLength(JSON.stringify(item));
    if (result.length >= 48 || bytes + size > 5000) break;
    result.push(item); bytes += size;
  }
  return { kind: 'source_excerpt', interpretation: 'not_evaluated', lines: result,
    truncated: result.length < [...selected].filter(i => lines[i].trim() && !/^\s*#/.test(lines[i])).length };
}

export function observeCandidateSource({ mission = {}, candidate = {}, sourceFiles = null, requiredFiles = [] }) {
  const binding = { missionId: mission.id || null, projectId: mission.projectId || null,
    candidateDigest: candidate.patchDigest || null, sourceRunId: candidate.sourceRunId || null };
  const unknown = reason => ({ schemaVersion: SOURCE_OBSERVATION_SCHEMA, status: 'unknown', reason, binding });
  if (!sourceFiles || !binding.missionId || !binding.sourceRunId || !digest(binding.candidateDigest)) return unknown('source_or_identity_not_observed');
  const names = [...new Set(requiredFiles)].sort();
  if (!names.length || names.length > MAX_FILES || names.some(name => !Object.hasOwn(sourceFiles, name)
    || typeof sourceFiles[name] !== 'string')) return unknown('source_set_incomplete');
  if (names.reduce((n, name) => n + Buffer.byteLength(sourceFiles[name]), 0) > MAX_SOURCE_BYTES) return unknown('source_size_limit');
  const files = names.map(name => {
    const source = sourceFiles[name];
    const normalized = name.endsWith('.py') ? pythonCommentFeature(source) : null;
    return { path: name, sourceDigest: contentDigest(source), bytes: Buffer.byteLength(source),
      featureMethod: normalized === null ? 'exact_utf8_bytes' : 'python_comment_whitespace_lexical/v1',
      featureDigest: contentDigest(normalized ?? source), configurationEvidence: configurationExcerpts(source) };
  });
  return { schemaVersion: SOURCE_OBSERVATION_SCHEMA, status: 'observed', binding, files,
    sourceSetDigest: contentDigest(canonicalJson(files.map(({ path, sourceDigest }) => ({ path, sourceDigest })))),
    implementationFeatureDigest: contentDigest(canonicalJson(files.map(({ path, featureMethod, featureDigest }) => ({ path, featureMethod, featureDigest })))),
    authority: 'workspace_source_observation', limitation: 'Syntactic admission feature only; not execution or behavioral equivalence.' };
}

export function sourceObservationMatches(observation, { mission, candidateDigest, sourceRunId }) {
  return observation?.schemaVersion === SOURCE_OBSERVATION_SCHEMA && observation.status === 'observed'
    && observation.authority === 'workspace_source_observation'
    && observation.binding?.missionId === mission?.id && observation.binding?.projectId === (mission?.projectId || null)
    && Boolean(sourceRunId) && observation.binding?.sourceRunId === sourceRunId
    && Boolean(candidateDigest) && observation.binding?.candidateDigest === candidateDigest
    && digest(observation.implementationFeatureDigest) && digest(observation.sourceSetDigest)
    && Array.isArray(observation.files) && observation.files.length > 0 && observation.files.length <= MAX_FILES
    && observation.files.every(file => file && typeof file.path === 'string' && digest(file.sourceDigest)
      && digest(file.featureDigest) && ['exact_utf8_bytes', 'python_comment_whitespace_lexical/v1'].includes(file.featureMethod))
    && observation.sourceSetDigest === contentDigest(canonicalJson(observation.files.map(({ path, sourceDigest }) => ({ path, sourceDigest }))))
    && observation.implementationFeatureDigest === contentDigest(canonicalJson(observation.files.map(({ path, featureMethod, featureDigest }) => ({ path, featureMethod, featureDigest }))));
}

/** Host manifest observation only. The plan names ranges, never their contents. */
export function observeWorkspaceDiff({ manifest, plan } = {}) {
  if (typeof manifest?.diff !== 'string' || !manifest.diff || !Array.isArray(manifest.changedFiles)
    || manifest.changedFiles.length > 256 || manifest.changedFiles.some(file => typeof file !== 'string')
    || contentDigest(manifest.diff) !== manifest.digest) return null;
  const changedFiles = manifest.changedFiles.map(file => file.replaceAll('\\', '/'));
  const raw = { schemaVersion: 'operator-studio.workspace-diff/v1', changedFiles, diff: manifest.diff };
  const witness = { schemaVersion: raw.schemaVersion, authority: 'host-workspace-manifest',
    actualDiffDigest: contentDigest(canonicalJson(raw)), rawDiffDigest: manifest.digest,
    diffBytes: Buffer.byteLength(manifest.diff), changedFiles };
  const requests = (Array.isArray(plan?.knowledgeUse) ? plan.knowledgeUse : []).flatMap((use, useIndex) => {
    const range = use?.implementation?.sourceRange, file = plan.changeScope?.[use?.implementation?.changeScopeIndex]?.file;
    return range && typeof file === 'string' && Number.isSafeInteger(range.startLine) && range.startLine > 0
      && Number.isSafeInteger(range.endLine) && range.endLine >= range.startLine
      ? [{ useIndex, file, ...range, lines: [], changedLines: 0 }] : [];
  });
  if (!requests.length) return witness; // Preserve legacy witness bytes.
  let file = null, remainingOld = 0, remainingNew = 0, newLine = 0, malformed = false;
  for (const row of manifest.diff.split('\n')) {
    if (remainingOld || remainingNew) {
      if (row.startsWith('\\ No newline at end of file')) continue;
      const kind = row[0];
      if (![' ', '+', '-'].includes(kind)) { malformed = true; break; }
      if (kind !== '+') remainingOld--;
      if (kind !== '-') remainingNew--;
      if (remainingOld < 0 || remainingNew < 0) { malformed = true; break; }
      if (kind !== '-') {
        for (const request of requests) if (request.file === file && newLine >= request.startLine && newLine <= request.endLine) {
          if (newLine !== request.startLine + request.lines.length) request.incomplete = true;
          request.lines.push(row.slice(1).replace(/\r$/, ''));
          if (kind === '+') request.changedLines++;
        }
        newLine++;
      }
      continue;
    }
    if (row.startsWith('diff --git ')) file = null;
    else if (row.startsWith('+++ ')) {
      let name = row.slice(4);
      if (name.startsWith('"')) { try { name = JSON.parse(name); } catch { name = ''; } }
      file = name.startsWith('b/') ? name.slice(2) : null;
    } else {
      const header = row.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (header) {
        remainingOld = Number(header[2] ?? 1); remainingNew = Number(header[4] ?? 1); newLine = Number(header[3]);
        if (![remainingOld, remainingNew, newLine].every(Number.isSafeInteger)) { malformed = true; break; }
      }
    }
  }
  malformed ||= Boolean(remainingOld || remainingNew);
  witness.sourceRanges = requests.map(({ lines, incomplete, ...request }) => {
    const covered = !malformed && !incomplete && lines.length === request.endLine - request.startLine + 1;
    return { ...request, status: covered && request.changedLines > 0 ? 'observed' : 'unavailable',
      ...(covered && request.changedLines > 0 ? { rangeDigest: contentDigest(canonicalJson(lines)) }
        : { reason: malformed ? 'host_diff_format_unavailable' : 'range_not_covered_by_added_diff_lines' }) };
  });
  return witness;
}
