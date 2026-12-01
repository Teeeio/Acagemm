import { assertFreshPausedDraft, assertDraftTestSpec } from './run-service.mjs';
import { assertMissionExecutionNotRetired, assertResourcesReleased } from '../cancellation-contract.mjs';
import { isStrictZeroSourceMission } from '../baseline-resolver.mjs';
import { isFixedOperatorMission } from '../fixed-operator-profiles.mjs';
import { normalizeOperatorLanguage } from '../operator-language.mjs';
import { assertSemanticSnapshot, semanticSourceDigest, semanticTestSpecDigest } from '../semantic-snapshot.mjs';
import { validateBaselineRunPy } from '../baseline-materializer.mjs';
import { createBaselineRequirementState } from '../evidence-state.mjs';
import { appendRuntimeEvent } from '../runtime-events.mjs';

const artifactError = (code, message, status = 409) => Object.assign(new Error(message), { code, status, retryable: false });
const plain = value => Boolean(value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
const exactKeys = (value, keys) => plain(value) && Reflect.ownKeys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const missingArtifact = baseline => plain(baseline) && baseline.required === true && baseline.kind === 'pytorch_reference'
  && baseline.status === 'missing' && baseline.source === null && baseline.evidence === null
  && baseline.materializer === null && baseline.oracleRunPy === null
  && baseline.resolution?.status === 'unresolved' && baseline.resolution?.resolvedAt === null;

const validateIndependentArtifactInput = (runPy, input) => {
  if (!exactKeys(input, ['repository', 'commit', 'path', 'revisionKind', 'contentDigest'])
    || input.revisionKind !== 'working-tree-file' || typeof runPy !== 'string' || !runPy.trim() || Buffer.byteLength(runPy, 'utf8') > 200000
    || runPy.includes('\0') || !validateBaselineRunPy(runPy, { allowExternalImports: false, requireGeneratedTests: true }).ok) {
    throw artifactError('BASELINE_ARTIFACT_INPUT_INVALID', 'A bounded, complete independent Python baseline artifact is required.', 400);
  }
};

// A file declaration is not a materializer execution or a measured baseline.
// Its source follows the existing user-provided-file import contract: captured
// repository HEAD identifies provenance; the independent bytes use their digest.
export const buildDeclaredIndependentArtifact = (state, mission, { runPy, source: input } = {}) => {
  validateIndependentArtifactInput(runPy, input);
  const active = assertSemanticSnapshot(state.semanticSnapshot, { requireFrozen: true });
  const saved = assertSemanticSnapshot(mission.semanticSnapshot, { requireFrozen: true });
  if (active.missionId !== mission.id || saved.missionId !== mission.id || active.digest !== saved.digest
    || semanticTestSpecDigest(active.testSpec) !== semanticTestSpecDigest(state.testMatrix.testSpec)
    || semanticTestSpecDigest(saved.testSpec) !== semanticTestSpecDigest(mission.testMatrix.testSpec)) {
    throw artifactError('MISSION_DRAFT_TEST_SPEC_INVALID', 'The original frozen semantic and test specifications must agree.');
  }
  const project = state.projects?.find(item => item.id === mission.projectId);
  const captured = project?.sourceImport, digest = semanticSourceDigest(runPy);
  const oracleFiles = (mission.sourceFiles || []).filter(file => file.role === 'oracle');
  const writable = normalizeOperatorLanguage(mission.implementation).allowedFiles;
  const canonicalPath = typeof input.path === 'string' && input.path.length <= 1024 && input.path.endsWith('.py')
    && !/[\\:\0]/u.test(input.path) && !input.path.startsWith('/')
    && input.path.split('/').every(part => part && part !== '.' && part !== '..' && part.trim() === part);
  if (!project || state.activeProjectId !== project.id || project.repository !== mission.repository
    || captured?.mode !== 'working-tree-snapshot' || typeof captured.repository !== 'string' || !captured.repository
    || !/^[a-f0-9]{40,64}$/u.test(captured.importedHead || '')
    || input.repository !== project.repository || input.commit !== captured.importedHead
    || input.revisionKind !== 'working-tree-file' || input.contentDigest !== digest || !canonicalPath
    || oracleFiles.length !== 1 || oracleFiles[0].path !== input.path
    || (mission.sourceFiles || []).some(file => file.role !== 'oracle' && file.path?.toLowerCase() === input.path.toLowerCase())
    || writable.some(file => file.toLowerCase() === input.path.toLowerCase())
    || [active.correctnessContract?.oracleDigest, active.benchmarkContract?.baselineDigest,
      saved.correctnessContract?.oracleDigest, saved.benchmarkContract?.baselineDigest].some(value => value != null && value !== digest)) {
    throw artifactError('BASELINE_ARTIFACT_SOURCE_MISMATCH', 'Source must match this Project captured HEAD and its declared independent oracle bytes.');
  }
  const source = {
    authority: 'user-provided', kind: 'pytorch_reference', repository: project.repository,
    commit: input.commit, path: input.path, operator: mission.operatorProfile?.operator || mission.operator || null,
    expandedSingleFile: true, revisionKind: 'working-tree-file', contentDigest: digest,
    originalRepository: captured.repository,
    reason: '用户提供的独立基线；commit 仅记录仓库 HEAD，实际文件以 contentDigest 绑定，不声明上游权威或测试通过。',
  };
  return createBaselineRequirementState({
    ...state.baseline, required: true, kind: 'pytorch_reference', status: 'missing', evidence: null,
    description: '用户提供独立基线文件已导入；正确性、性能与来源权威均未验证。',
    sourcePolicy: { requireAuthority: false, requireSingleFileExpansion: true, allowGeneratedV0: false },
    resolution: { status: 'unresolved', strategy: 'user-provided-file', attemptedAuthority: false,
      skippedAuthority: true, skippedAuthorityReason: '用户提供独立基线，不声明上游权威。', reason: '文件工件就绪，等待真实测试。' },
    source, oracleRunPy: runPy,
    materializer: { status: 'completed', mode: 'user-provided-file', runId: null, source: structuredClone(source),
      result: { runPy, source: structuredClone(source), report: {
        schemaVersion: 'operator-studio.baseline-file-import/v1', mode: 'user-provided-file',
        source: structuredClone(source), contentDigest: digest,
        validation: validateBaselineRunPy(runPy, { allowExternalImports: false, requireGeneratedTests: true }),
        testSpec: structuredClone(state.testMatrix.testSpec),
      } },
    },
  });
};

const declareIndependentArtifact = async (loaded, body, persistState) => {
  if (!exactKeys(body, ['independentArtifact']) || !exactKeys(body.independentArtifact, ['runPy', 'source'])
    || !exactKeys(body.independentArtifact.source, ['repository', 'commit', 'path', 'revisionKind', 'contentDigest'])) {
    throw artifactError('BASELINE_ARTIFACT_INPUT_INVALID', 'Independent artifact accepts only runPy and its source declaration.', 400);
  }
  validateIndependentArtifactInput(body.independentArtifact.runPy, body.independentArtifact.source);
  const state = structuredClone(loaded);
  const mission = state.missions?.find(item => item.id === state.activeMissionId);
  if (!mission) throw artifactError('MISSION_NOT_FOUND', 'Active Mission does not exist.', 404);
  if (isStrictZeroSourceMission(mission) || isFixedOperatorMission(mission)) {
    throw artifactError('BASELINE_ARTIFACT_DECLARATION_UNAVAILABLE', 'This Mission retains its original authoritative materialization path.');
  }
  assertMissionExecutionNotRetired(state, mission.id);
  assertResourcesReleased(state);
  assertFreshPausedDraft(state, mission, { allowPreparationRetry: false });
  assertDraftTestSpec(state, mission);
  if (!missingArtifact(state.baseline) || !missingArtifact(mission.baseline)) {
    throw artifactError('BASELINE_ARTIFACT_ALREADY_DECLARED', 'Existing baseline state cannot be replaced by an artifact declaration.');
  }
  const baseline = buildDeclaredIndependentArtifact(state, mission, body.independentArtifact);
  state.baseline = baseline;
  mission.baseline = structuredClone(baseline);
  appendRuntimeEvent(state, 'baseline.independent_artifact_declared', {
    missionId: mission.id, source: structuredClone(baseline.source), contentDigest: baseline.source.contentDigest,
    testSpecDigest: semanticTestSpecDigest(state.testMatrix.testSpec), materializerExecuted: false,
    baselineMeasured: false, hardwareQualified: false,
  }, { kind: 'baseline', mode: 'user-provided-file' });
  return { status: 'applied', state: await persistState(state), result: { runId: null } };
};

export const createBaselineService = ({ loadState, persistState, executeCommand, journal, registry, guardMutation = () => {}, guardWorkflowTransition } = {}) => {
  if (typeof loadState !== 'function' || typeof persistState !== 'function' || typeof executeCommand !== 'function' || !journal || !registry || typeof guardWorkflowTransition !== 'function') {
    throw new TypeError('Baseline service requires state, command, guard, journal, and registry dependencies.');
  }

  const materialize = async (body = {}) => {
    const state = await loadState();
    if (body && Object.hasOwn(body, 'independentArtifact')) return declareIndependentArtifact(state, body, persistState);
    guardMutation(state);
    guardWorkflowTransition(state, { stages: ['diagnosis', 'candidate', 'validation'], label: 'Baseline 单文件展开' });
    return executeCommand({ journal, saveState: persistState, registry, state, type: 'materialize-baseline', body, expectedVersion: state.stateVersion });
  };

  return Object.freeze({ materialize });
};
