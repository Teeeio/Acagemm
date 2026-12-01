import { coverageIsComplete } from './correctness-coverage.mjs';
import { canonicalJson, contentDigest, assertPackagePath, sourceFilesForRole } from './execution-package-contract.mjs';
import { assertSemanticSnapshot, semanticTestSpecDigest } from './semantic-snapshot.mjs';
import { assertPendingCandidateBundle } from './pending-candidate-bundle-contract.mjs';
import { validateEvidenceDecision } from './knowledge-state.mjs';

export const BEST_CANDIDATE_EXPORT_SCHEMA = 'operator-studio.best-candidate-export/v1';
export const BEST_CANDIDATE_SOURCE_SCHEMA = 'operator-studio.best-candidate-source/v1';
const fail = (code, message) => Object.assign(new Error(message), { code, status: 409 });
const clone = value => structuredClone(value);
const hash = value => contentDigest(canonicalJson(value));
const referenceKeys = ['missionId', 'candidateId', 'patchDigest', 'manifestDigest', 'sourceRunId',
  'roundId', 'baselineDigest', 'semanticDigest', 'testSpecDigest'];
const decisionMatches = (decision, identity) => validateEvidenceDecision(decision).valid
  && decision.binding.candidateId === identity.candidateId
  && decision.binding.candidateDigest === identity.patchDigest
  && decision.binding.runId === identity.testRunId;
const retainable = decision => decision.correctness.passed === true && decision.benchmark.valid === true
  && (decision.adoption.status === 'allowed'
    || (decision.progress?.status === 'improved_current_best' && decision.progress.retainable === true));
const frozenReferenceFor = benchmark => benchmark?.automaticFrozenCandidate ?? null;
const frozenManifestFor = benchmark => benchmark?.pendingManifestDigest ?? frozenReferenceFor(benchmark)?.manifestDigest;
const bestSnapshot = best => {
  const { frozenCandidate: _reference, ...snapshot } = best;
  return clone(snapshot);
};

// Called only after the ordinary receipt -> Gate -> currentBest transition.
// This does not choose a winner or authorize publication; it records the frozen
// source reference of the winner already retained by that transition.
export const bindRetainedBestCandidate = (state, pending, { settledAt } = {}) => {
  const best = state.currentBest;
  const benchmark = state.benchmark;
  const decision = best?.evidenceDecision;
  const identity = { ...Object.fromEntries(referenceKeys.map(key => [key, pending[key]])),
    testRunId: benchmark?.runId, taskId: benchmark?.testTaskId,
    baselineRunId: state.baseline?.evidence?.runId, baselineTaskId: state.baseline?.evidence?.testTaskId };
  if (!best || best.candidateId !== pending.candidateId || best.candidateDigest !== pending.patchDigest
    || best.evidenceRunId !== identity.testRunId || benchmark?.status !== 'complete'
    || benchmark.purpose !== 'candidate' || frozenManifestFor(benchmark) !== pending.manifestDigest
    || benchmark.resourceRelease?.confirmed !== true || state.baseline?.status !== 'complete'
    || !identity.baselineRunId || !identity.baselineTaskId || !decisionMatches(decision, identity)
    || !retainable(decision)) return false;
  if (best.frozenCandidate?.reference?.manifestDigest === pending.manifestDigest
    && best.frozenCandidate.identity?.testRunId === identity.testRunId) return false;
  if (contentDigest(state.baseline.oracleRunPy || state.baseline.materializer?.result?.runPy || '') !== pending.baselineDigest) {
    throw fail('BEST_CANDIDATE_BASELINE_MISMATCH', '已保留候选的独立基线字节与受测冻结副本不一致。');
  }
  const acceptance = { settledAt, retainedAs: best.retainedAs, targetMet: decision.adoption.status === 'allowed',
    best: bestSnapshot(best), evidenceDecision: clone(decision), gate: clone(state.decisionReview?.gate || null),
    baselineEvidence: clone(state.baseline.evidence),
    benchmark: clone(Object.fromEntries(['status', 'purpose', 'runId', 'testTaskId', 'candidate',
      'pendingManifestDigest', 'automaticFrozenCandidate', 'semanticBinding', 'matrix', 'result', 'comparisonBaseline',
      'executionPackage', 'resourceRelease', 'evidenceDecision'].map(key => [key, benchmark[key] ?? null]))) };
  const evidenceDigest = hash({ identity, acceptance });
  state.currentBest = { ...best, frozenCandidate: { schemaVersion: BEST_CANDIDATE_SOURCE_SCHEMA,
    reference: clone(pending), identity, acceptance, evidenceDigest } };
  return true;
};

export const bindAutomaticBestCandidate = state => {
  const reference = frozenReferenceFor(state.benchmark);
  if (!reference) return false;
  return bindRetainedBestCandidate(state, reference, {
    settledAt: state.decisionReview?.resolvedAt || state.benchmark?.completedAt || new Date().toISOString(),
  });
};

// Pure receipt validation shared by source export and exact retained-parent
// lookup. It does not verify source bytes, select a best or issue a new verdict.
export const assertRetainedBestEvidence = (best, { historicalSourceOnly = false } = {}) => {
  const binding = best?.frozenCandidate;
  if (!binding || binding.schemaVersion !== BEST_CANDIDATE_SOURCE_SCHEMA) {
    throw fail('BEST_CANDIDATE_SOURCE_UNAVAILABLE', '此最佳候选没有可核验的冻结源码工件；不能用当前待测候选代替，请重新完成冻结测试与反馈。');
  }
  const { reference, identity, acceptance, evidenceDigest } = binding;
  if (!best || !reference || !identity || !acceptance || !acceptance.best || !acceptance.benchmark || referenceKeys.some(key => !identity[key] || identity[key] !== reference[key])
    || ['testRunId', 'taskId', 'baselineRunId', 'baselineTaskId'].some(key => typeof identity[key] !== 'string' || !identity[key])
    || !Number.isFinite(Date.parse(acceptance.settledAt))
    || hash({ identity, acceptance }) !== evidenceDigest
    || canonicalJson(bestSnapshot(best)) !== canonicalJson(acceptance.best)) {
    throw fail('BEST_CANDIDATE_IDENTITY_MISMATCH', '最佳候选、冻结源码及验收回执身份不一致。');
  }
  const benchmark = acceptance.benchmark;
  const decision = acceptance.evidenceDecision;
  const decisionBound = historicalSourceOnly
    ? decision?.binding?.candidateId === identity.candidateId && decision.binding.candidateDigest === identity.patchDigest && decision.binding.runId === identity.testRunId
    : decisionMatches(decision, identity) && retainable(decision);
  if (!decisionBound
    || canonicalJson(decision) !== canonicalJson(acceptance.best.evidenceDecision)
    || canonicalJson(decision) !== canonicalJson(benchmark.evidenceDecision ?? acceptance.gate?.decision)
    || (decision.binding.semanticDigest && decision.binding.semanticDigest !== identity.semanticDigest)
    || acceptance.best.candidateId !== identity.candidateId || acceptance.best.candidateDigest !== identity.patchDigest
    || acceptance.best.evidenceRunId !== identity.testRunId || benchmark?.status !== 'complete'
    || benchmark.purpose !== 'candidate' || benchmark.runId !== identity.testRunId || benchmark.testTaskId !== identity.taskId
    || frozenManifestFor(benchmark) !== identity.manifestDigest
    || benchmark.candidate?.id !== identity.candidateId || benchmark.candidate?.digest !== identity.patchDigest
    || benchmark.candidate?.sourceRunId !== identity.sourceRunId
    || benchmark.resourceRelease?.confirmed !== true
    || (benchmark.automaticFrozenCandidate && referenceKeys.some(key => benchmark.automaticFrozenCandidate[key] !== identity[key]))
    || benchmark.comparisonBaseline?.runId !== identity.baselineRunId
    || acceptance.baselineEvidence?.runId !== identity.baselineRunId
    || acceptance.baselineEvidence?.testTaskId !== identity.baselineTaskId
    || benchmark.semanticBinding?.semanticDigest !== identity.semanticDigest
    || benchmark.semanticBinding?.testSpecDigest !== identity.testSpecDigest
    || (benchmark.semanticBinding?.baselineDigest && benchmark.semanticBinding.baselineDigest !== identity.baselineDigest)
    || (benchmark.semanticBinding?.oracleDigest && benchmark.semanticBinding.oracleDigest !== identity.baselineDigest)
    || acceptance.targetMet !== (decision.adoption.status === 'allowed')) {
    throw fail('BEST_CANDIDATE_EVIDENCE_MISMATCH', '最佳候选的测试、独立基线或冻结验收条件不完整或不匹配。');
  }
  return binding;
};

const assertSourceBinding = (best, binding, bundle, { historicalSourceOnly = false } = {}) => {
  // Export/reuse DTOs separate the frozen binding from their best snapshot.
  assertRetainedBestEvidence({ ...best, frozenCandidate: binding }, { historicalSourceOnly });
  const { identity, acceptance } = binding;
  if (referenceKeys.some(key => identity[key] !== (key === 'manifestDigest' ? bundle.manifestDigest : bundle.manifest[key]))) {
    throw fail('BEST_CANDIDATE_IDENTITY_MISMATCH', '最佳候选、冻结源码及验收回执身份不一致。');
  }
  if (canonicalJson(acceptance.benchmark.matrix) !== canonicalJson(bundle.manifest.testMatrix)
    || !bundle.manifest.baseline?.metadata?.kind || !bundle.manifest.baseline.metadata.source
    || !bundle.baseline.size) {
    throw fail('BEST_CANDIDATE_EVIDENCE_MISMATCH', '最佳候选的测试、独立基线或冻结验收条件不完整或不匹配。');
  }
};

const replayFor = (bundle, acceptance) => ({
  schemaVersion: 'operator-studio.best-candidate-replay/v1',
  mode: 'offline-integrity-check',
  candidateDirectory: 'sources', entrypoint: 'sources/' + bundle.manifest.entrypoint,
  baselineFile: 'baseline/oracle.py', baselineDigest: bundle.manifest.baselineDigest,
  baselineProvenance: clone(bundle.manifest.baseline.metadata),
  implementation: clone(bundle.manifest.mission.implementation),
  requestedHardware: clone(bundle.manifest.mission.hardware),
  targetProfile: clone(bundle.manifest.mission.targetProfile ?? null),
  observedEnvironment: clone(acceptance.benchmark.result?.environment ?? null),
  executionPackage: clone(acceptance.benchmark.executionPackage ?? null),
  testMatrix: clone(bundle.manifest.testMatrix), testSpec: clone(bundle.manifest.testSpec),
  contract: 'Candidate run(inputs); the separate frozen baseline/oracle.py supplies get_inputs, reference/run, correctness cases and benchmark inputs. Source and baseline namespaces must remain separate.',
  requirements: 'Install the explicitly selected implementation toolchain and matching target hardware environment before an operator rerun. No model access or original Runtime state is needed to check this package.',
  limitation: 'Offline checking verifies identities and bytes only. It does not execute an operator, certify current-device performance, or grant publication authority.',
});

export const createBestCandidateExport = ({ best, bundle }) => {
  assertPendingCandidateBundle(bundle);
  assertSourceBinding(best, best.frozenCandidate, bundle);
  const binding = best.frozenCandidate;
  const document = { schemaVersion: BEST_CANDIDATE_EXPORT_SCHEMA, identity: clone(binding.identity),
    best: bestSnapshot(best), acceptance: clone(binding.acceptance), evidenceDigest: binding.evidenceDigest,
    bundle: clone(bundle), replay: replayFor(bundle, binding.acceptance) };
  assertBestCandidateExport(document);
  return document;
};

// Shared by the read-only API, materializer and hardware-free replay CLI.
// The hashes are local integrity checks, never execution signatures.
export const assertBestCandidateExport = document => {
  if (!document || document.schemaVersion !== BEST_CANDIDATE_EXPORT_SCHEMA) {
    throw fail('BEST_CANDIDATE_EXPORT_INVALID', '不支持的最佳候选导出格式。');
  }
  assertPendingCandidateBundle(document.bundle);
  const binding = { schemaVersion: BEST_CANDIDATE_SOURCE_SCHEMA,
    reference: { ...document.identity }, identity: document.identity,
    acceptance: document.acceptance, evidenceDigest: document.evidenceDigest };
  assertSourceBinding(document.best, binding, document.bundle);
  if (canonicalJson(document.replay) !== canonicalJson(replayFor(document.bundle, document.acceptance))) {
    throw fail('BEST_CANDIDATE_REPLAY_MISMATCH', '重放说明必须与冻结入口、基线和测试契约一致。');
  }
  return document;
};

// Historical source integrity does not regrade an old policy or issue a verdict.
export const createCurrentBestSourceReference = ({ best, bundle }) => {
  assertPendingCandidateBundle(bundle);
  assertSourceBinding(best, best.frozenCandidate, bundle, { historicalSourceOnly: true });
  const binding = best.frozenCandidate;
  const document = { schemaVersion: 'operator-studio.current-best-source-reference/v1',
    identity: clone(binding.identity), best: bestSnapshot(best), acceptance: clone(binding.acceptance),
    evidenceDigest: binding.evidenceDigest, bundle: clone(bundle), currentVerdict: null };
  assertCurrentBestSourceReference(document);
  return document;
};
export const assertCurrentBestSourceReference = document => {
  if (document?.schemaVersion !== 'operator-studio.current-best-source-reference/v1' || document.currentVerdict !== null)
    throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'Historical source reference cannot carry a current verdict.');
  assertPendingCandidateBundle(document.bundle);
  assertSourceBinding(document.best, { schemaVersion: BEST_CANDIDATE_SOURCE_SCHEMA,
    reference: document.identity, identity: document.identity, acceptance: document.acceptance,
    evidenceDigest: document.evidenceDigest }, document.bundle, { historicalSourceOnly: true });
  const spec = document.bundle.manifest.testSpec, rows = document.acceptance.benchmark.result?.benchmark;
  const required = spec.correctness.requestedCases, profiles = spec.benchmark.requiredProfiles;
  const complete = row => row?.correctness?.passed === true && coverageIsComplete(row.correctness)
    && Number(row.correctness.coverage.requiredCases) === required
    && row.settled === true && row.comparisonUsable === true;
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(profiles) || !profiles.length
    || !profiles.every(profile => rows.some(row => (row.profile || (profiles.length === 1 ? profiles[0] : null)) === profile && complete(row)))
    || rows.some(row => !complete(row)))
    throw fail('REFERENCE_REUSE_SOURCE_INCOMPLETE', 'Historical source needs complete raw correctness and settled comparable profiles.');
  return document;
};

// Reference reuse measures immutable source; it does not renew its generation.
const frozenReceiptKeys = ['schemaVersion', 'taskId', 'requestId', 'missionId', 'purpose', 'candidateId',
  'patchDigest', 'sourceRunId', 'status', 'submittedAt', 'completedAt', 'resourceReleaseConfirmed', 'requestDigest'];
export const assertFrozenCandidateSourceReference = document => {
  const reject = () => { throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'Frozen source requires its exact released original queue receipt, without a verdict.'); };
  if (document?.schemaVersion !== 'operator-studio.frozen-candidate-source-reference/v1' || document.currentVerdict !== null
    || Object.keys(document).sort().join(',') !== ['schemaVersion', 'identity', 'bundle', 'sourceReceipt', 'currentVerdict'].sort().join(',')) reject();
  assertPendingCandidateBundle(document.bundle);
  const m = document.bundle.manifest, receipt = document.sourceReceipt, identity = document.identity;
  if (!m.baseline?.metadata?.kind || !m.baseline.metadata.source || !document.bundle.baseline.size
    || !identity || Object.keys(identity).sort().join(',') !== [...referenceKeys, 'baselineRunId'].sort().join(',')
    || referenceKeys.some(key => identity[key] !== (key === 'manifestDigest' ? document.bundle.manifestDigest : m[key]))
    || identity.baselineRunId !== null && (typeof identity.baselineRunId !== 'string' || !identity.baselineRunId)
    || !receipt || Object.keys(receipt).sort().join(',') !== [...frozenReceiptKeys].sort().join(',')
    || receipt.schemaVersion !== 'operator-studio.frozen-candidate-source-receipt/v1'
    || typeof receipt.taskId !== 'string' || !receipt.taskId || typeof receipt.requestId !== 'string' || !receipt.requestId
    || receipt.missionId !== m.missionId || receipt.purpose !== 'candidate' || receipt.candidateId !== m.candidateId
    || receipt.patchDigest !== m.patchDigest || receipt.sourceRunId !== m.sourceRunId
    || !['completed', 'failed', 'cancelled'].includes(receipt.status) || receipt.resourceReleaseConfirmed !== true
    || !/^sha256:[a-f0-9]{64}$/.test(receipt.requestDigest || '')
    || !Number.isFinite(Date.parse(receipt.submittedAt)) || !Number.isFinite(Date.parse(receipt.completedAt))
    || Date.parse(receipt.completedAt) < Date.parse(receipt.submittedAt)) reject();
  return document;
};

// This receipt authorizes access to immutable source only. A failed/cancelled
// original task contributes no correctness, performance or historical verdict.
export const createFrozenCandidateSourceReference = ({ reference, bundle, task }) => {
  assertPendingCandidateBundle(bundle);
  const m = bundle.manifest, payload = task?.payload;
  if (!reference || referenceKeys.some(key => reference[key] !== (key === 'manifestDigest' ? bundle.manifestDigest : m[key]))
    || !payload || payload.missionId !== m.missionId || payload.purpose !== 'candidate'
    || payload.candidate?.id !== m.candidateId || payload.candidate?.digest !== m.patchDigest
    || payload.candidate?.sourceRunId !== m.sourceRunId || task.resourceRelease?.confirmed !== true
    || task.dispatchClaim || task.cancelClaim || !['completed', 'failed', 'cancelled'].includes(task.status))
    throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'Original frozen candidate and released queue task do not match.');
  const document = { schemaVersion: 'operator-studio.frozen-candidate-source-reference/v1',
    identity: { ...Object.fromEntries(referenceKeys.map(key => [key, clone(reference[key])])),
      baselineRunId: payload.baselineRunId || payload.baseline?.runId || null },
    bundle: clone(bundle), currentVerdict: null,
    sourceReceipt: { schemaVersion: 'operator-studio.frozen-candidate-source-receipt/v1',
      taskId: task.taskId, requestId: payload.requestId, missionId: payload.missionId, purpose: payload.purpose,
      candidateId: payload.candidate.id, patchDigest: payload.candidate.digest, sourceRunId: payload.candidate.sourceRunId,
      status: task.status, submittedAt: task.submittedAt, completedAt: task.completedAt,
      resourceReleaseConfirmed: true, requestDigest: hash(payload) } };
  return assertFrozenCandidateSourceReference(document);
};

const projectImportSchema = 'operator-studio.project-import-source-reference/v1';
const sha = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
export const projectImportSourcePaths = mission => {
  const arrays = [mission?.sourceFiles, mission?.sourcePolicy?.sourceFiles, mission?.implementation?.sourceFiles];
  if (arrays.some(value => value != null && !Array.isArray(value)))
    throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'Source declarations must be explicit arrays.');
  const paths = [...new Set(arrays.flatMap(value => value || []).map(file => typeof file === 'string' ? file : file?.path))].sort();
  if (!paths.length || paths.length > 32) throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'Imported source requires a bounded complete declaration.');
  for (const name of paths) {
    assertPackagePath(name);
    if (name.includes(',') || /[<>"|?*]/.test(name) || name.split('/').some(part => ['.git', '.operator-studio'].includes(part.toLowerCase())))
      throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'Reserved imported source path.');
  }
  if (new Set(paths.map(name => name.toLowerCase())).size !== paths.length)
    throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'Imported source paths collide.');
  return paths;
};
export const projectImportSourceDigest = ({ entrypoint, files }) => hash({ entrypoint,
  files: files.map(({ path, digest, size }) => ({ path, digest, size })) });

// A Project import is an immutable source input, never a pending generation or
// historical candidate verdict. Only the host reader supplies these blob bytes.
export const createProjectImportSourceReference = ({ mission, project, source, baseline, testMatrix }) => {
  if (!baseline?.kind || !baseline.source || !Array.isArray(source?.files))
    throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'Imported source requires declared independent baseline provenance and host-captured files.');
  const paths = projectImportSourcePaths(mission);
  const entrypoints = paths.filter(name => ['run.py', 'operator/run.py'].includes(name));
  const oracles = [...new Set(sourceFilesForRole(mission, 'oracle').map(file => file.path))];
  if (entrypoints.length !== 1 || oracles.length !== 1 || !paths.includes(oracles[0]) || oracles[0] === entrypoints[0])
    throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'An imported candidate needs one bridge and one separately declared oracle.');
  const files = clone(source.files), descriptors = files.map(({ path, digest, size }) => ({ path, digest, size }));
  const oracle = files.find(file => file.path === oracles[0]);
  const sourceReceipt = { schemaVersion: 'operator-studio.project-import-source-receipt/v1',
    projectId: project.id, repository: project.repository, sourceImport: clone(project.sourceImport),
    entrypoint: entrypoints[0], files: descriptors };
  if (source.projectId !== project.id || source.repository !== project.repository
    || canonicalJson(source.sourceImport) !== canonicalJson(project.sourceImport))
    throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'Imported source reader returned another Project identity.');
  const manifest = { schemaVersion: 'operator-studio.project-import-source-manifest/v1',
    sourceProjectId: project.id, importedHead: project.sourceImport.importedHead,
    snapshotDigest: project.sourceImport.snapshotDigest, entrypoint: entrypoints[0], files: descriptors,
    baselineDigest: oracle?.digest, baseline: { metadata: { kind: baseline?.kind, source: clone(baseline?.source) } },
    mission: Object.fromEntries(['id', 'projectId', 'repository', 'objective', 'operatorProfile', 'metric', 'hardware',
      'targetProfile', 'implementation', 'sourcePolicy', 'sourceFiles'].map(key => [key, clone(mission[key] ?? null)])),
    semanticSnapshot: clone(mission.semanticSnapshot), testMatrix: clone(testMatrix),
    testSpec: clone(mission.semanticSnapshot?.testSpec) };
  const document = { schemaVersion: projectImportSchema, currentVerdict: null, sourceReceipt,
    bundle: { manifest, manifestDigest: hash(manifest), files,
      baseline: oracle ? { ...clone(oracle), path: 'baseline/oracle.py' } : null } };
  return assertProjectImportSourceReference(document);
};

export const assertProjectImportSourceReference = document => {
  const reject = () => { throw fail('REFERENCE_REUSE_SOURCE_INVALID', 'Project import source, bytes, oracle and frozen contracts must match.'); };
  if (!exact(document, ['schemaVersion', 'currentVerdict', 'sourceReceipt', 'bundle'])
    || document.schemaVersion !== projectImportSchema || document.currentVerdict !== null) reject();
  const { bundle, sourceReceipt: receipt } = document, m = bundle?.manifest, imported = receipt?.sourceImport;
  if (!exact(bundle, ['manifest', 'manifestDigest', 'files', 'baseline'])
    || !exact(receipt, ['schemaVersion', 'projectId', 'repository', 'sourceImport', 'entrypoint', 'files'])
    || receipt.schemaVersion !== 'operator-studio.project-import-source-receipt/v1'
    || !exact(imported, ['schemaVersion', 'mode', 'repository', 'canonicalRepository', 'head', 'indexDigest', 'snapshotDigest',
      'dirty', 'fileCount', 'totalBytes', 'importedHead', 'importedAt'])
    || imported.schemaVersion !== 1 || imported.mode !== 'working-tree-snapshot'
    || !/^[a-f0-9]{40,64}$/.test(imported.importedHead || '') || !sha(imported.snapshotDigest)
    || !Number.isFinite(Date.parse(imported.importedAt)) || !Number.isSafeInteger(imported.fileCount) || imported.fileCount < 1
    || !Number.isSafeInteger(imported.totalBytes) || imported.totalBytes < 1
    || !exact(m, ['schemaVersion', 'sourceProjectId', 'importedHead', 'snapshotDigest', 'entrypoint', 'files', 'baselineDigest',
      'baseline', 'mission', 'semanticSnapshot', 'testMatrix', 'testSpec'])
    || m.schemaVersion !== 'operator-studio.project-import-source-manifest/v1' || bundle.manifestDigest !== hash(m)
    || !receipt.projectId || receipt.projectId !== m.sourceProjectId || receipt.projectId !== m.mission?.projectId
    || !receipt.repository || receipt.repository !== m.mission.repository
    || imported.importedHead !== m.importedHead || imported.snapshotDigest !== m.snapshotDigest
    || receipt.entrypoint !== m.entrypoint || canonicalJson(receipt.files) !== canonicalJson(m.files)
    || !Array.isArray(bundle.files) || !bundle.files.length || bundle.files.length > 32) reject();
  assertSemanticSnapshot(m.semanticSnapshot, { requireFrozen: true });
  if (m.semanticSnapshot.missionId !== m.mission.id || semanticTestSpecDigest(m.testSpec) !== semanticTestSpecDigest(m.testMatrix?.testSpec)
    || semanticTestSpecDigest(m.testSpec) !== semanticTestSpecDigest(m.semanticSnapshot.testSpec)) reject();
  const paths = projectImportSourcePaths(m.mission), oracles = [...new Set(sourceFilesForRole(m.mission, 'oracle').map(file => file.path))];
  if (paths.filter(name => ['run.py', 'operator/run.py'].includes(name)).length !== 1
    || !paths.includes(m.entrypoint) || !['run.py', 'operator/run.py'].includes(m.entrypoint)
    || canonicalJson(bundle.files.map(file => file.path)) !== canonicalJson(paths)
    || canonicalJson(m.files) !== canonicalJson(bundle.files.map(({ path, digest, size }) => ({ path, digest, size })))) reject();
  let total = 0;
  for (const file of [...bundle.files, bundle.baseline]) {
    if (!exact(file, ['path', 'digest', 'size', 'encoding', 'content']) || file.encoding !== 'base64'
      || !sha(file.digest) || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > 1024 * 1024
      || typeof file.content !== 'string') reject();
    const bytes = Buffer.from(file.content, 'base64');
    if (bytes.toString('base64') !== file.content || bytes.length !== file.size || contentDigest(bytes) !== file.digest
      || !Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes) || bytes.includes(0)) reject();
    if (file !== bundle.baseline) total += file.size;
  }
  const oracle = bundle.files.find(file => file.path === oracles[0]);
  if (total > 1024 * 1024 || oracles.length !== 1 || oracles[0] === m.entrypoint || !oracle?.size
    || !bundle.files.find(file => file.path === m.entrypoint)?.size
    || bundle.baseline.path !== 'baseline/oracle.py' || bundle.baseline.digest !== oracle.digest
    || bundle.baseline.content !== oracle.content || m.baselineDigest !== oracle.digest
    || !m.baseline?.metadata?.kind || !m.baseline.metadata.source
    || m.semanticSnapshot.correctnessContract?.oracleDigest !== oracle.digest
    || m.semanticSnapshot.benchmarkContract?.baselineDigest !== oracle.digest) reject();
  return document;
};

export const assertReusableSourceReference = document => document?.schemaVersion === projectImportSchema
  ? assertProjectImportSourceReference(document) : document?.schemaVersion === 'operator-studio.frozen-candidate-source-reference/v1'
    ? assertFrozenCandidateSourceReference(document) : assertCurrentBestSourceReference(document);

export const referenceReuseOrigin = document => {
  assertReusableSourceReference(document);
  const m = document.bundle.manifest;
  if (document.schemaVersion === projectImportSchema)
    return { kind: 'reference-reuse', from: 'project-import', sourceProjectId: m.sourceProjectId,
      importedHead: m.importedHead, snapshotDigest: m.snapshotDigest, manifestDigest: document.bundle.manifestDigest,
      sourceReceiptDigest: hash(document.sourceReceipt), sourceDigest: projectImportSourceDigest(m) };
  if (document.schemaVersion === 'operator-studio.frozen-candidate-source-reference/v1')
    return { kind: 'reference-reuse', from: 'frozen-candidate', sourceMissionId: m.missionId,
      manifestDigest: document.bundle.manifestDigest, sourceCandidateId: m.candidateId,
      sourceRunId: m.sourceRunId, roundId: m.roundId, patchDigest: m.patchDigest,
      sourceReceiptDigest: hash(document.sourceReceipt), sourceReceiptStatus: document.sourceReceipt.status,
      sourceDigest: hash({ entrypoint: m.entrypoint, files: m.files }) };
  return { kind: 'reference-reuse', from: 'current-best', sourceMissionId: m.missionId,
    manifestDigest: document.bundle.manifestDigest, sourceCandidateId: m.candidateId,
    sourceRunId: m.sourceRunId, roundId: m.roundId, patchDigest: m.patchDigest,
    evidenceDigest: document.evidenceDigest, historicalDecisionDigest: hash(document.acceptance.evidenceDecision),
    historicalDecisionVersion: { schemaVersion: document.acceptance.evidenceDecision.schemaVersion, policyVersion: document.acceptance.evidenceDecision.policyVersion },
    sourceDigest: hash({ entrypoint: m.entrypoint, files: m.files }) };
};

export const assertReferenceReuseTarget = (state, document, { admitted = false, nowMs = Date.now() } = {}) => {
  const origin = referenceReuseOrigin(document), m = document.bundle.manifest;
  const mission = state.missions?.find(item => item.id === state.activeMissionId);
  const reject = message => { throw fail('REFERENCE_REUSE_REJECTED', message); };
  if (!mission || mission.id === origin.sourceMissionId || state.missionPaused !== true
    || mission.executionMode === 'generate-only' || state.agent?.runId || state.researchAgent?.runId
    || state.runHistory?.length || state.iterationStats?.roundBudget || state.iterationStats?.pendingValidation
    || state.iterationStats?.pendingTest || ['stopped', 'completed'].includes(state.iterationStats?.loopStatus)
    || ['round', 'performanceRounds', 'correctnessAttempts', 'totalCorrectnessAttempts', 'researchRounds'].some(key => Number(state.iterationStats?.[key] || 0) !== 0))
    reject('Source reuse requires a paused validation Mission without generation or iteration history.');
  if (!admitted && (state.patchApplied || state.appliedCandidateId || state.candidateEvaluations?.length || state.currentBest?.candidateId))
    reject('Source reuse requires a target without a previous candidate.');
  if (state.workflowRecovery?.commandRecovery?.status === 'blocked') reject('Resolve the original command recovery first.');
  const started = Date.parse(state.missionBudgetStartedAt), budget = state.missionBudgetMs;
  const deadlineMs = started + budget;
  if (!Number.isFinite(started) || !Number.isFinite(budget) || budget <= 0 || started > nowMs || deadlineMs <= nowMs)
    reject('The target needs its own finite, already-started and unexpired Mission clock.');
  if (mission.semanticSnapshot?.status !== 'frozen' || state.baseline?.status !== 'complete'
    || !state.baseline.evidence?.runId || !state.baseline.evidence?.testTaskId
    || state.baseline.evidence.runId === document.identity?.baselineRunId
    || contentDigest(state.baseline.oracleRunPy || state.baseline.materializer?.result?.runPy || '') !== m.baselineDigest)
    reject('A separately measured target baseline with the exact independent oracle is required.');
  for (const key of ['semanticContract', 'correctnessContract', 'benchmarkContract'])
    if (canonicalJson(mission.semanticSnapshot[key] ?? null) !== canonicalJson(m.semanticSnapshot[key] ?? null)) reject('Source/target semantics differ: ' + key);
  for (const key of ['objective', 'operatorProfile', 'metric', 'hardware', 'targetProfile', 'implementation', 'sourcePolicy'])
    if (canonicalJson(mission[key] ?? null) !== canonicalJson(m.mission[key] ?? null)) reject('Source/target contract differs: ' + key);
  if (origin.from === 'frozen-candidate' && canonicalJson(mission.sourceFiles ?? null) !== canonicalJson(m.mission.sourceFiles ?? null))
    reject('Source/target source declarations differ.');
  if (origin.from === 'project-import') {
    const project = state.projects?.find(item => item.id === origin.sourceProjectId);
    if (!project || mission.projectId !== project.id || state.activeProjectId !== project.id || mission.repository !== project.repository
      || m.mission.id !== mission.id || canonicalJson(mission.sourceFiles ?? null) !== canonicalJson(m.mission.sourceFiles ?? null)
      || canonicalJson(project.sourceImport) !== canonicalJson(document.sourceReceipt.sourceImport))
      reject('Imported source must belong to this active Project and unchanged source declaration.');
  }
  if (canonicalJson(state.testMatrix) !== canonicalJson(m.testMatrix)) reject('The complete source test matrix must be preserved.');
  if (document.bundle.files.find(file => file.path === m.entrypoint)?.digest === m.baselineDigest)
    reject('Candidate source must be distinct from its independent oracle.');
  return { origin, deadlineAt: new Date(deadlineMs).toISOString(), remainingMs: deadlineMs - nowMs };
};

export const assertReferenceReuseWorkspace = (document, observation) => {
  assertReusableSourceReference(document);
  const files = document.bundle.files, actual = observation?.sourceFiles;
  const untracked = observation?.manifest?.untrackedFiles;
  if (!actual || canonicalJson(Object.keys(actual).sort()) !== canonicalJson(files.map(file => file.path).sort())
    || (untracked !== undefined && (!Array.isArray(untracked) || untracked.some(name => !files.some(file => file.path === name))))
    || files.some(file => Buffer.byteLength(actual[file.path] ?? '') !== file.size || contentDigest(actual[file.path] ?? '') !== file.digest)
    || !/^sha256:[a-f0-9]{64}$/.test(observation?.manifest?.digest || ''))
    throw fail('REFERENCE_REUSE_WORKSPACE_CHANGED', 'Target Workspace does not contain the exact verified source closure.');
  return { diffDigest: observation.manifest.digest, dirty: observation.manifest.dirty,
    sourceDigest: referenceReuseOrigin(document).sourceDigest };
};
