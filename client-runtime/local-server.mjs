import { createMissionRuntimeScope } from './mission-runtime-scope.mjs';
import { createTestResourceGuard } from './test-resource-guard.mjs';
import {createReviewedFeedbackCommands} from './application/reviewed-feedback-command.mjs';
import {createReviewedCandidateIntake} from './ascend910b-remote/reviewed-candidate-intake.mjs';
import {createReviewedCandidateCommands} from './application/reviewed-candidate-command.mjs';
import { createMissionProjectState } from './mission-project-state.mjs';
import { createCandidateCommands, verifyReferenceReuse } from './application/candidate-commands.mjs';
import { createPendingCandidateStore } from './pending-candidate-store.mjs';
import { createPendingAttemptWorkspace } from './pending-attempt-workspace.mjs';
import { createPendingAttemptCommands } from './application/pending-attempt-command.mjs';
import { createMissionContinuationCommands } from './application/mission-continuation-command.mjs';
import { createMissionContinuationService } from './application/mission-continuation-service.mjs';
import { createMissionContinuationRoutes } from './server/mission-continuation-routes.mjs';
import { createBenchmarkCommands } from './application/benchmark-command.mjs';
import { createDecisionCommands } from './application/decision-commands.mjs';
import { createAgentCommands } from './application/agent-commands.mjs';
import { agentSettingsDisabledReason, agentSettingsFromEnvironment } from './agent-settings.mjs';
import { createAgentSettingsStore } from './agent-settings-store.mjs';
import { createAgentSettingsService } from './application/agent-settings-service.mjs';
import { createAgentBackendInspector } from './agent-backend-inspector.mjs';
import { createAgentSettingsRoutes } from './server/agent-settings-routes.mjs';
import { createAgentConnectionsStore } from './agent-connections-store.mjs';
import { createAgentProviderCatalog } from './agent-provider-catalog.mjs';
import { createAgentConnectionsService } from './application/agent-connections-service.mjs';
import { createAgentConnectionsRoutes } from './server/agent-connections-routes.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createExecutionBackendSlot } from './execution-backend-slot.mjs';
import { constants as bufferConstants } from 'node:buffer';
import { createExperienceRepository } from './experience-repository.mjs';
import { createSharedMaterialReview } from './shared-material-review.mjs';
import { statePath } from './state-snapshot-storage.mjs';
import { inspectExperimentEnvironment } from './experiment-storage.mjs';
import { bindMissionExperiment } from './experiment-memory.mjs';
import { createExperienceService } from './application/experience-service.mjs';
import { createExperienceApiService } from './application/experience-api-service.mjs';
import { createRoundExperienceService } from './application/round-experience-service.mjs';
import { UNIFIED_KNOWLEDGE_POLICY_VERSION, WIKI_SELECTION_POLICY_VERSION, buildKnowledgeSourceSnippets } from './experience-selection.mjs';
import { createSharedGpuExperienceVerifier, createMetaxC500ExperienceVerifier, createSharedGpuExperiencePreflight } from './application/shared-gpu-experience-verifier.mjs';
import { createCpuExperienceVerifier } from './cpu-execution-evidence.mjs';
import { createExperienceRoutes } from './server/experience-routes.mjs';
import { createServer } from 'node:http';
import { createRuntimeLifecycleService } from './application/runtime-lifecycle-service.mjs';
import { createRuntimeMaintenanceService } from './application/runtime-maintenance-service.mjs';
import { createRuntimeAdvanceRoutes } from './server/runtime-advance-routes.mjs';
import { createWorkflowCommandPolicy } from './application/workflow-command-policy.mjs';
import { writeFileSync, openSync, closeSync, fstatSync, readSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeOperatorLanguage } from './operator-language.mjs';
import { addAuditEvent } from './runtime-events.mjs';
import { applyOperatorTestSnapshot } from './operator-test-evidence.mjs';
import { createCurrentBestState, normalizeMissionBudgetMs, createResearchAgentState } from './mission-state-shapes.mjs';
import { ensureStorage, loadState as loadPersistedState, readState as readPersistedState, resetFixtureData, saveState as savePersistedState, runtimeDir, iterationTraceStore } from './state-store.mjs';
import { createIterationTraceService } from './application/iteration-trace-service.mjs';
import { createIterationTraceRoutes } from './server/iteration-trace-routes.mjs';
import { buildBenchmarkLogsForMatrix, refreshReferenceAgent, refreshReferenceBenchmark } from './state-reference-runtime.mjs';
import { runAutomaticAdoption, markCandidateAccepted, runKnowledgeMaintenance } from './knowledge-state.mjs';
import { bindAutomaticBestCandidate } from './best-candidate-export.mjs';
import { createDecisionReviewState } from './evidence-state.mjs';
import { workspaceDir, missionSourceDirFor, ensureMissionWorkspace, ensureProjectLayout, workspaceDirForMission, artifactDirForMission, baselineDirForMission, rebuildMissionWorkspaceFromRepository, resetMissionWorkspace, restoreWorkspaceCheckpoint, workspaceFiles, researchDirForMission } from './state-workspace.mjs';
import { isMaximizeMission } from './mission-objective.mjs';
import { acquireSelectedSources, createAgentRuntime, isResearchAgentActive } from './agent-runtime.mjs';
import { isManagedWorkspaceRuntimeMode } from './agent-runtime/capabilities.mjs';
import { appendRuntimeEvent } from './runtime-events.mjs';
import { advanceIteration, selectResearchDirection, settleGenerationAttemptBeforeStart } from './iteration-loop.mjs';
import { createCommandJournal, executeCommand, hashKey } from './command-journal.mjs';
import { testServiceClient } from './test-service-client.mjs';
import { createOperatorTestQueue } from './operator-test-queue.mjs';
import { consumeWorkflowRecoveryBudget, reconcileWorkflowState } from './workflow-kernel.mjs';
import { normalizeWorkflowError, serializeWorkflowError } from './workflow-error.mjs';
import { createSupervisedPreparationExecutor, createLocalC500CancellationRecoveryVerifier, createLocalC500ServiceClient, localC500Config as localExecutionConfig } from './local-c500-service-client.mjs';
import { createConfiguredAscendRemoteRuntime, createAscendRemoteRuntimeRoutes } from './ascend910b-remote/production-runtime.mjs';
import { createConfiguredAscendInContainer } from './ascend910b-remote/in-container-runtime.mjs';
import { createOperatorTestTool } from './operator-test-tool.mjs';
import { createExecutionPackageStore } from './execution-package-store.mjs';
import { canonicalJson, contentDigest, sourceFilesForRole } from './execution-package-contract.mjs';
import { importExecutionPackage } from './execution-package-import.mjs';
import { createExecutionPackageImportService } from './application/execution-package-import-service.mjs';
import { createExecutionPackageRoutes } from './server/execution-package-routes.mjs';
import { createAcceleratorEnvironmentResolver, createAcceleratorPackageAdapter } from './accelerator-package-adapter.mjs';
import { acceleratorProbeTimeoutMs } from './accelerator-probe-policy.mjs';
import { findAcceleratorBackend } from './accelerator-backends.mjs';
import { createSharedGpuEnvironmentResolver, createSharedGpuPackageAdapter, SHARED_GPU_PACKAGE_ADAPTER, SHARED_GPU_PACKAGE_PORT, sharedGpuEnvironment } from './local-shared-gpu-package-adapter.mjs';
import { qualifySharedGpuImplementation } from './shared-gpu-runtime.mjs';
import { migrateLocalC500TesterState } from './local-c500-state-migration.mjs';
import { LOCAL_C500_RUNTIME_CONTRACT_VERSION } from './local-c500-runtime-contract.mjs';
import { workspaceManager } from './workspace-manager.mjs';
import { assertMissionIntent } from './mission-intent.mjs';
import { nativeDirectoryPicker } from './native-directory-picker.mjs';
import { dataDir } from './storage-paths.mjs';
import { isFixedOperatorMission } from './fixed-operator-profiles.mjs';
import { createSemanticSnapshot, createSemanticTaskBinding, freezeSemanticSnapshot } from './semantic-snapshot.mjs';
import { createStateRepository } from './state-repository.mjs';
import { createJsonResponder, createLocalHttpRequestValidator, createStaticFileHandler, readJson, sendSse as sse } from './server/http.mjs';
import { createSystemRoutes } from './server/system-routes.mjs';
import { createFilesystemService, directoryExists } from './server/filesystem-service.mjs';
import { createFilesystemRoutes } from './server/filesystem-routes.mjs';
import { resolvePythonExecutable } from './platform-runtime.mjs';
import { createProjectRoutes } from './server/project-routes.mjs';
import { createMissionRoutes } from './server/mission-routes.mjs';
import { createProjectsService } from './application/projects-service.mjs';
import { createMissionsService } from './application/missions-service.mjs';
import { createMissionQueryService } from './application/mission-query-service.mjs';
import { createMissionQueryRoutes } from './server/mission-query-routes.mjs';
import { createSemanticRoutes } from './server/semantic-routes.mjs';
import { createSemanticService } from './application/semantic-service.mjs';
import { createResearchService } from './application/research-service.mjs';
import { createRunService } from './application/run-service.mjs';
import { createResearchRoutes } from './server/research-routes.mjs';
import { createRunRoutes } from './server/run-routes.mjs';
import { createReviewActionRoutes } from './server/review-action-routes.mjs';
import { createReviewActionService } from './application/review-action-service.mjs';
import { createDecisionRoutes } from './server/decision-routes.mjs';
import { createDecisionService } from './application/decision-service.mjs';
import { createCandidateValidationRoutes } from './server/candidate-validation-routes.mjs';
import { createCandidateValidationService, readCurrentBestSourceReference, readFrozenCandidateSourceReference, readProjectImportSourceReference, readDiagnosticComparisonSource } from './application/candidate-validation-service.mjs';
import { createBaselineRoutes } from './server/baseline-routes.mjs';
import { createBaselineService } from './application/baseline-service.mjs';
import { createReferencePreparationCommands } from './application/reference-preparation-command.mjs';
import { createReferencePreparationService } from './application/reference-preparation-service.mjs';
import { createReferencePreparationRoutes } from './server/reference-preparation-routes.mjs';
import { applyExecutionSettingsEnvironment, executionSettingsFromEnvironment, executionSettingsDisabledReason } from './execution-settings.mjs';
import { createExecutionSettingsStore } from './execution-settings-store.mjs';
import { createExecutionEnvironmentInspector } from './execution-environment-inspector.mjs';
import { createExecutionSettingsService } from './application/execution-settings-service.mjs';
import { createExecutionSettingsRoutes } from './server/execution-settings-routes.mjs';
import { TARGET_CAPABILITIES } from './target-capability-registry.mjs';
import { createOperatorTestRoutes } from './server/operator-test-routes.mjs';
import { createOperatorTestService } from './application/operator-test-service.mjs';
import { createMissionControlRoutes } from './server/mission-control-routes.mjs';
import { createMissionControlService } from './application/mission-control-service.mjs';
import { createKnowledgeRoutes } from './server/knowledge-routes.mjs';
import { createKnowledgeService } from './application/knowledge-service.mjs';
import { createSourceService } from './application/source-service.mjs';
import { createSourceAcquisitionService } from './application/source-acquisition-service.mjs';
import { loadSourceMirrorPolicy } from './source-mirror-policy.mjs';
import { createIterationResearchService } from './application/iteration-research-service.mjs';
import { createRoundRecoveryService } from './application/round-recovery-service.mjs';
import { createAgentRoundService } from './application/agent-round-service.mjs';
import { createRoundPreflightService } from './application/round-preflight-service.mjs';
import { createTargetStartAdmission, createTargetQualificationService } from './application/target-start-admission.mjs';
import { createRoundArtifactGuard } from './application/round-artifact-guard.mjs';
import { createBaselineSourceService } from './application/baseline-source-service.mjs';
import { createMaterializerPolicyService } from './application/materializer-policy-service.mjs';
import { projectBaselineFailure } from './application/baseline-failure-projection.mjs';
import { createBenchmarkProjectionService } from './application/benchmark-projection-service.mjs';
import { createBenchmarkPackagePreparer } from './application/benchmark-package-preparation-service.mjs';
import { createRepositoryAdoptionService } from './application/repository-adoption-service.mjs';
import { selectAutopilotCandidate } from './application/autopilot-candidate-service.mjs';
import { createAutopilotContextService } from './application/autopilot-context-service.mjs';
import { createAutopilotCandidateActionService } from './application/autopilot-candidate-action-service.mjs';
import { createAutopilotValidationService } from './application/autopilot-validation-service.mjs';
import { createAutopilotService } from './application/autopilot-service.mjs';
import { createAutopilotFixedProfileService } from './application/autopilot-fixed-profile-service.mjs';
import { createAutopilotStrictSourceService } from './application/autopilot-strict-source-service.mjs';
import { createAutopilotCandidateBaselineService } from './application/autopilot-candidate-baseline-service.mjs';
import { createBaselineBenchmarkService } from './application/baseline-benchmark-service.mjs';
import { createBaselineMaterializerCommandService } from './application/baseline-materializer-command-service.mjs';
import { createBaselineSourceInspectionService } from './application/baseline-source-inspection-service.mjs';
import { createBaselineMaterializerRecoveryService } from './application/baseline-materializer-recovery-service.mjs';
import { createSourceRegistryIntegrityService } from './application/source-registry-integrity-service.mjs';
import { isAcquiringSourceDirectory } from './source-registry-integrity.mjs';
import { createIterationService } from './application/iteration-service.mjs';
import { createRuntimeProjectionService } from './application/runtime-projection-service.mjs';
import { createRuntimeAdvanceService } from './application/runtime-advance-service.mjs';
import { createBaselineOrchestrationService } from './application/baseline-orchestration-service.mjs';
import { createRuntimeStatePipelineService } from './application/runtime-state-pipeline-service.mjs';
import { createPendingTestProgressService } from './application/pending-test-progress-service.mjs';
import { createPendingFeedbackCommands } from './application/pending-feedback-commands.mjs';
import { createMainRoundOrchestrationService } from './application/main-round-orchestration-service.mjs';
import { createRuntimeQueryRoutes } from './server/runtime-query-routes.mjs';
import { createRuntimeQueryService } from './application/runtime-query-service.mjs';
import { createRuntimeStateRoutes } from './server/runtime-state-routes.mjs';
import { createRuntimeStateService } from './application/runtime-state-service.mjs';
import { createResetRoutes } from './server/reset-routes.mjs';
import { createResetService } from './application/reset-service.mjs';
import {
  baselineMatchesMatrix,
  buildSemanticBaselineSource,
  inferAuthoritativeBaselineSource,
  isSemanticBaselineSource,
  isStrictZeroSourceMission,
  missionShapeKeyFor,
  normalizeBaselineKind,
  resolveBaselineRunPlan,
  selectResearchBaselineSource,
} from './baseline-resolver.mjs';

import { createStateWorkspace } from './state-workspace.mjs';

const inContainerExecution = await createConfiguredAscendInContainer();
const retirementOnly = process.env.OPERATOR_RETIREMENT_ONLY_CONFIG
  ? JSON.parse(await readFile(process.env.OPERATOR_RETIREMENT_ONLY_CONFIG, 'utf8')) : null;
if (retirementOnly && (retirementOnly.schemaVersion !== 'operator-studio.job-loss-retirement-config/v1'
  || process.env.OPERATOR_AUTO_TICK !== '0' || path.resolve(retirementOnly.runtimeDir || '') !== runtimeDir
  || path.resolve(retirementOnly.dataDir || '') !== dataDir))
  throw Object.assign(new Error('Retirement maintenance requires pinned storage roots and disabled automatic advancement.'), { code: 'JOB_LOSS_AUTHORIZATION_REQUIRED' });
const experimentIsolation = await inspectExperimentEnvironment();
const originalAgentRuntime = createAgentRuntime({ experimentIsolation,
  readResearchExperience: async ({ state, mission, roundId, signal }) => {
    if (signal?.aborted) throw signal.reason;
    const query = await roundExperienceService.buildQueryWithSource({ state, mission, roundId });
    if (signal?.aborted) throw signal.reason;
    const { context } = await experienceService.retrieveWithSelection(query);
    if (signal?.aborted) throw signal.reason;
    return context;
  },
  analysisEndpoint: `http://127.0.0.1:${Number(process.env.API_PORT || process.env.PORT || 4173)}/api/operator-tests/analysis`,
  readAnalysisTasks: async missionId => (await operatorTestQueue.readTasks())
    .filter(task => task.payload?.missionId === missionId && task.payload.purpose === 'analysis')
    .slice(-8).map(task => ({ taskId: task.taskId, sourceTaskId: task.payload.analysisSource?.queueTaskId, status: task.status })),
});
const agentRuntime = inContainerExecution ? inContainerExecution.restrictAgent(originalAgentRuntime) : originalAgentRuntime;
const { applyCandidatePatch, createWorkspaceCheckpoint } = createStateWorkspace({ initializeStorage: ensureStorage });
const serverDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(serverDir, '..');
// Opt-in host observations use the existing process log, never persisted state,
// admission, deadlines or scored samples. Only bounded identity fields leave a port.
const runtimeTimingEnabled = process.env.OPERATOR_RUNTIME_TIMING === '1';
const timingIdentity = input => {
  const state = input?.state || input;
  const missionId = state?.activeMissionId || input?.binding?.missionId || input?.missionId;
  const packageDigest = typeof input === 'string' ? input : input?.packageDigest;
  return {
    missionId: typeof missionId === 'string' ? missionId.slice(0, 128) : null,
    stateVersion: Number.isFinite(state?.stateVersion) ? state.stateVersion : null,
    packageDigest: typeof packageDigest === 'string' && /^sha256:[a-f0-9]{64}$/.test(packageDigest) ? packageDigest : null,
  };
};
const emitRuntimeTiming = (stage, input, startedAt, started, outcome) => {
  try {
    console.log('[runtime-timing] ' + JSON.stringify({ schemaVersion: 'operator-studio.runtime-timing/v1',
      component: 'product-backend-runtime', pid: process.pid, stage, startedAt,
      durationMs: performance.now() - started, outcome, ...timingIdentity(input) }));
  } catch { /* Observation failure cannot change an execution outcome. */ }
};
const timedRuntime = async (stage, input, operation) => {
  if (!runtimeTimingEnabled) return operation();
  const startedAt = new Date().toISOString(), started = performance.now(); let outcome = 'failed';
  try { const value = await operation(); outcome = 'completed'; return value; }
  finally { emitRuntimeTiming(stage, input, startedAt, started, outcome); }
};
const timedRuntimeSync = (stage, input, operation) => {
  if (!runtimeTimingEnabled) return operation();
  const startedAt = new Date().toISOString(), started = performance.now(); let outcome = 'failed';
  try { const value = operation(); outcome = 'completed'; return value; }
  finally { emitRuntimeTiming(stage, input, startedAt, started, outcome); }
};
const observeRuntimePorts = (component, port, methods) => {
  if (!runtimeTimingEnabled || !port) return port;
  return Object.freeze({ ...port, ...Object.fromEntries(methods.filter(name => typeof port[name] === 'function')
    .map(name => [name, (...args) => timedRuntime(component + '.' + name, args[0], () => port[name](...args))])) });
};

const remoteExecution = await createConfiguredAscendRemoteRuntime();
const localC500Config = remoteExecution?.descriptor || (inContainerExecution ? inContainerExecution.descriptor(localExecutionConfig) : localExecutionConfig);
const missionProjectState = createMissionProjectState({ rootDir, workspaceDir, workspaceDirForMission, missionSourceDirFor });
const { createWorkflowRecoveryState, resetMissionRunState, selectMission, resumeMissionState, startAgentRun } = missionProjectState;
const distDir = path.join(rootDir, 'dist');
const serverPidPath = path.join(runtimeDir, retirementOnly ? 'operator-studio-retirement.pid' : 'operator-studio.pid');
const port = Number(process.env.API_PORT || process.env.PORT || 4173);
const serveWeb = process.env.SERVE_WEB !== 'false';
const runtimeOwnerPid = Number(process.env.OPERATOR_RUNTIME_OWNER_PID || 0);
// 受控经验研究条件：只在环境变量确实存在时才传给组合出的轮次服务。空串或未知值由服务构造期
// 同步拒绝，因此在监听端口、写 PID、启动 Agent/GPU 之前就失败；未配置部署行为完全不变。
// 这不是新的 Mission 设置或 API：唯一的开关就是部署环境变量本身。
const experienceCondition = Object.hasOwn(process.env, 'OPERATOR_EXPERIENCE_CONDITION')
  ? process.env.OPERATOR_EXPERIENCE_CONDITION
  : undefined;
const processAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
const startedAt = new Date().toISOString();
const bridge = {
  schemaVersion: 1,
  service: 'operator-studio-client-runtime',
  pid: process.pid,
  port,
  apiUrl: `http://127.0.0.1:${port}`,
  serveWeb,
  dataDir,
  runtimeDir,
  runtimeContractVersion: LOCAL_C500_RUNTIME_CONTRACT_VERSION,
  ownerPid: runtimeOwnerPid || null,
  startedAt,
  executionConfigurationDigest: process.env.OPERATOR_EXECUTION_CONFIG_DIGEST || null,
  ...(experimentIsolation ? { experimentIsolation } : {}),
};
const sharedGpuPackageRoot = process.env.OPERATOR_EXECUTION_PACKAGE_DIR
  ? path.resolve(process.env.OPERATOR_EXECUTION_PACKAGE_DIR)
  : path.join(runtimeDir, 'execution-packages');
const acceleratorBackend = findAcceleratorBackend(localC500Config.kind);
const acceleratorProbeLimitMs = acceleratorBackend ? acceleratorProbeTimeoutMs() : 30000;
const packageInspectionTimeoutMs = Number(process.env.OPERATOR_PACKAGE_INSPECTION_TIMEOUT_MS || acceleratorProbeLimitMs);
const packageAdapterIdentity = acceleratorBackend?.adapter || SHARED_GPU_PACKAGE_ADAPTER;
const packagePort = acceleratorBackend?.packagePort || SHARED_GPU_PACKAGE_PORT;
const hotExecutionEnabled = localC500Config.kind === 'local-shared-gpu' && !remoteExecution && !inContainerExecution
  && !process.env.OPERATOR_LOCAL_C500_COMMAND && executionSettingsDisabledReason(process.env) === null;
const testResourceGuard = createTestResourceGuard({ readTasks: () => operatorTestQueue.readTasks(),
  hasPreparationBarrier: () => supervisedPreparation?.hasBarrier() || false });
const buildSharedGpuContext = settings => {
  const environment = applyExecutionSettingsEnvironment(process.env, settings);
  const python = resolvePythonExecutable({ rootDir, env: environment });
  const configurationDigest = `sha256:${createHash('sha256').update(JSON.stringify({ backendId: settings.backendId,
    pythonExecutable: python, hardwareDisabled: process.env.OPERATOR_HARDWARE_DISABLED === '1' })).digest('hex')}`;
  environment.OPERATOR_EXECUTION_CONFIG_DIGEST = configurationDigest;
  const preparation = createSupervisedPreparationExecutor({ root: path.join(sharedGpuPackageRoot, 'supervised-preparations'),
    isBlocked: testResourceGuard.beforePreparation, environment });
  // Store deadlines can expire before an underlying probe or AST child closes.
  // Keep those raw operations bound to this context until they really settle.
  let pendingOperations = 0;
  const track = (port, methods) => ({ ...port, ...Object.fromEntries(methods.map(name => [name, async (...args) => {
    pendingOperations++;
    try { return await port[name](...args); } finally { pendingOperations--; }
  }])) });
  const environments = track(createSharedGpuEnvironmentResolver({ beforeProbe: testResourceGuard.beforeProbe,
    qualifyImplementation: options => qualifySharedGpuImplementation({ ...options, execute: preparation.execute, inspect: preparation.inspect }),
    probeOptions: { rootDir, python, nvidiaSmi: environment.OPERATOR_GPU_NVIDIA_SMI || 'nvidia-smi',
      requireCudaToolkit: environment.OPERATOR_GPU_REQUIRE_NVCC === '1', timeoutMs: Math.min(30000, packageInspectionTimeoutMs) } }), ['resolve']);
  const adapter = track(createSharedGpuPackageAdapter({ rootDir: path.join(sharedGpuPackageRoot, 'adapter'), python }), ['prepare']);
  const packages = createExecutionPackageStore({ rootDir: path.join(sharedGpuPackageRoot, 'store'), environments,
    adapters: { [SHARED_GPU_PACKAGE_ADAPTER.id]: adapter }, inspectionTimeoutMs: packageInspectionTimeoutMs });
  const backend = createLocalC500ServiceClient({ preparationBarrier: preparation.hasBarrier,
    packageResolver: payload => resolvePreparedPackage(packages, adapter, payload), executionEnvironment: { python, environment } });
  const tool = createOperatorTestTool({ backend, packages });
  return { preparation, environments, adapter, packages, backend, tool, hasPendingOperations: () => pendingOperations > 0,
    effective: { ...settings, hardwareDisabled: environment.OPERATOR_HARDWARE_DISABLED === '1', configurationDigest } };
};
const executionSlot = hotExecutionEnabled ? createExecutionBackendSlot({ backendId: localC500Config.kind,
  context: buildSharedGpuContext(executionSettingsFromEnvironment(process.env)) }) : null;
const originalSharedGpuEnvironmentResolver = executionSlot?.port('environments') || inContainerExecution?.environments || remoteExecution?.environmentResolver || (acceleratorBackend
  ? createAcceleratorEnvironmentResolver({ backendId: acceleratorBackend.id, beforeProbe: testResourceGuard.beforeProbe, probeOptions: { rootDir,
    python: resolvePythonExecutable({ rootDir }), timeoutMs: Math.min(acceleratorProbeLimitMs, packageInspectionTimeoutMs) } })
  : localC500Config.kind === 'local-shared-gpu'
  ? createSharedGpuEnvironmentResolver({ beforeProbe: testResourceGuard.beforeProbe,
    qualifyImplementation: options => qualifySharedGpuImplementation({ ...options,
      execute: supervisedPreparation.execute, inspect: supervisedPreparation.inspect }), probeOptions: {
    rootDir,
    python: process.env.OPERATOR_GPU_PYTHON || resolvePythonExecutable({ rootDir }),
    nvidiaSmi: process.env.OPERATOR_GPU_NVIDIA_SMI || 'nvidia-smi',
    requireCudaToolkit: process.env.OPERATOR_GPU_REQUIRE_NVCC === '1',
    timeoutMs: Math.min(30000, packageInspectionTimeoutMs),
  } }) : null);
const sharedGpuEnvironmentResolver = observeRuntimePorts('environment', originalSharedGpuEnvironmentResolver, ['resolve']);
const assertTargetReady = createTargetStartAdmission({ isResourceDeferred: testResourceGuard.isBusyError, qualify: acceleratorBackend
  ? ({ refresh, signal, deadline }) => sharedGpuEnvironmentResolver.resolve(packagePort.environmentId, { refresh, signal, deadline })
  : localC500Config.kind === 'local-shared-gpu' ? options => options.implementationLanguage === 'triton'
    ? sharedGpuEnvironmentResolver.resolve(packagePort.environmentId, options) : undefined : null });
const supervisedPreparation = executionSlot?.port('preparation') || (acceleratorBackend?.id === 'local-metax-c500' || localC500Config.kind === 'local-shared-gpu'
  ? createSupervisedPreparationExecutor({ root: path.join(sharedGpuPackageRoot, 'supervised-preparations'),
    isBlocked: testResourceGuard.beforePreparation }) : null);
const sharedGpuPackageAdapter = executionSlot?.port('adapter') || (remoteExecution ? null : acceleratorBackend
  ? createAcceleratorPackageAdapter({ backendId: acceleratorBackend.id, rootDir: path.join(sharedGpuPackageRoot, 'adapter'), ...(inContainerExecution ? {execFileImpl:inContainerExecution.execFileImpl} : {}), ...(supervisedPreparation ? { prepareLoad: supervisedPreparation.execute, inspectPrepareLoad: supervisedPreparation.inspect } : {}) })
  : localC500Config.kind === 'local-shared-gpu'
  ? createSharedGpuPackageAdapter({ rootDir: path.join(sharedGpuPackageRoot, 'adapter') }) : null);
const originalExecutionPackageStore = executionSlot?.port('packages') || remoteExecution?.packages || (sharedGpuPackageAdapter
  ? createExecutionPackageStore({ rootDir: path.join(sharedGpuPackageRoot, 'store'), environments: sharedGpuEnvironmentResolver,
    adapters: { [packageAdapterIdentity.id]: sharedGpuPackageAdapter },
    inspectionTimeoutMs: packageInspectionTimeoutMs })
  : null);
const executionPackageStore = observeRuntimePorts('package', originalExecutionPackageStore, ['assemble', 'validate', 'prepare', 'reconcilePreparation', 'verifyAdmission', 'prepareReferenceAnalysis', 'inspectSource', 'readSource']);
const executionPackageImportService = executionPackageStore ? createExecutionPackageImportService({ store: executionPackageStore, importSource: async input => { await testResourceGuard.beforeProbe(); return importExecutionPackage({ store: executionPackageStore, ...input }); } }) : {
  import: async () => { throw Object.assign(new Error('Execution package import requires an enabled trusted package backend.'), { code: 'PACKAGE_BACKEND_UNAVAILABLE', status: 503 }); },
};
async function resolvePreparedPackage(packageStore, packageAdapter, payload) {
  if (inContainerExecution) await inContainerExecution.assert();
  if (!packageStore || !packageAdapter) return null;
  const verified = await packageStore.verifyAdmission(payload);
  const artifact = await packageAdapter.verifyPreparedArtifact({ manifest: verified.manifest, environment: verified.environment, preparedArtifactDigest: verified.admission.preparedArtifactDigest });
  if (artifact?.valid !== true || !artifact.root) throw Object.assign(new Error('Prepared execution package is unavailable.'), { code: 'PACKAGE_PREPARED_ARTIFACT_CHANGED', status: 409 });
  const files = {};
  for (const layer of verified.manifest.layers) for (const descriptor of layer.files) {
    const full = path.join(artifact.root, ...descriptor.path.split('/'));
    const bytes = await readFile(full);
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) throw Object.assign(new Error('Python shared-GPU adapter accepts UTF-8 package files only.'), { code: 'PACKAGE_FILE_ENCODING_INVALID', status: 422 });
    files[descriptor.path] = text;
  }
  const candidate = files[verified.manifest.entrypoints.candidate];
  const oracle = files[verified.manifest.entrypoints.acceptance];
  const implementationFiles = Object.fromEntries(Object.entries(files).filter(([name]) => name !== verified.manifest.entrypoints.candidate && name !== verified.manifest.entrypoints.acceptance));
  return { runPy: candidate, oracleRunPy: oracle, implementationFiles,
    ...(verified.diagnosticEnvironment ? { diagnosticExecutionBinding: {
      sourceEnvironmentDigest: verified.environment.digest,
      diagnosticEnvironmentDigest: verified.diagnosticEnvironment.digest,
      observed: structuredClone(verified.diagnosticEnvironment.observed),
    } } : {}),
    ...(acceleratorBackend?.id === 'local-metax-c500' ? { candidateNativeSources: verified.manifest.layers.filter(layer => layer.role === 'candidate').flatMap(layer => layer.files).filter(file => /\.(cu|cpp)$/i.test(file.path)).map(file => file.path) } : {}), packageDigest: payload.packageDigest, admissionId: payload.admissionId };
}
const resolvePreparedSharedGpuPackage = payload => resolvePreparedPackage(executionPackageStore, sharedGpuPackageAdapter, payload);
const verifyCancellationRecovery = createLocalC500CancellationRecoveryVerifier({file:process.env.OPERATOR_LOCAL_C500_RELEASE_RECOVERY_FILE,sha256:process.env.OPERATOR_LOCAL_C500_RELEASE_RECOVERY_SHA256});
if (verifyCancellationRecovery && (acceleratorBackend?.id !== 'local-metax-c500' || process.env.OPERATOR_AUTO_TICK !== '0' || process.env.OPERATOR_HARDWARE_DISABLED !== '1' || process.env.OPERATOR_LOCAL_C500_MOCK === '1' || process.env.OPERATOR_LOCAL_C500_SIMULATION === '1' || process.env.OPERATOR_LOCAL_CPU === '1')) throw Object.assign(new Error('Cancellation recovery requires an explicit hardware-disabled maintenance runtime.'),{code:'LOCAL_C500_CANCELLATION_RECOVERY_REJECTED',status:409});
const localBackend = observeRuntimePorts('backend', executionSlot?.port('backend') || (!remoteExecution && localC500Config.enabled
  ? createLocalC500ServiceClient({ ...(verifyCancellationRecovery ? {verifyCancellationRecovery} : {}), ...(inContainerExecution ? {fileBoundary:inContainerExecution.fileBoundary} : {}), ...(supervisedPreparation ? { preparationBarrier: supervisedPreparation.hasBarrier } : {}), packageResolver: executionPackageStore ? resolvePreparedSharedGpuPackage : null,
    ...(acceleratorBackend ? { inspectEnvironmentFailure: () => sharedGpuEnvironmentResolver.inspectFailure() } : {}) })
  : null), ['get', 'advance']);
const activeTestServiceClient = observeRuntimePorts('tool', executionSlot?.current().tool || remoteExecution?.serviceClient || (executionPackageStore
  ? createOperatorTestTool({ backend: localBackend, packages: executionPackageStore })
  : localBackend || testServiceClient), ['get', 'advance']);
const operatorTestQueue = createOperatorTestQueue({ backendId: localC500Config.kind || 'operator-test-service', serviceClient: testResourceGuard.wrapBackend(activeTestServiceClient),
  ...(runtimeTimingEnabled ? { onIoTiming: observation => console.log('[runtime-io-timing] ' + JSON.stringify({
    schemaVersion: 'operator-studio.runtime-io-timing/v1', pid: process.pid, at: new Date().toISOString(), ...observation })) } : {}),
  ...(executionPackageStore ? { submitTimeoutMs: packageInspectionTimeoutMs } : {}) });
const experienceRepository = createExperienceRepository({ rootDir: path.join(runtimeDir, 'experiences') });
// The synchronous review port must exclude every Agent-writable Workspace.
// Observe the atomic committed snapshot without advancing or entering its writer.
const readKnowledgeWorkspaceRoots = () => {
  const fd = openSync(statePath, 'r');
  let state;
  try {
    const before = fstatSync(fd, { bigint: true });
    const size = Number(before.size);
    if (!before.isFile() || before.nlink !== 1n || !Number.isSafeInteger(size) || size <= 0
      || !Number.isSafeInteger(size + 1) || size + 1 > bufferConstants.MAX_LENGTH) throw new Error('Workspace snapshot is unavailable.');
    const bytes = Buffer.alloc(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, length);
      if (count === 0) break;
      length += count;
    }
    const after = fstatSync(fd, { bigint: true });
    if (length !== size || !after.isFile() || ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'nlink'].some(key => before[key] !== after[key])
      || after.nlink !== 1n) throw new Error('Workspace snapshot changed while reading.');
    state = JSON.parse(bytes.subarray(0, length).toString('utf8'));
  } finally { closeSync(fd); }
  if (!Array.isArray(state.projects) || !Array.isArray(state.missions)
    || state.projects.some(project => !project || typeof project.id !== 'string')
    || state.missions.some(mission => !mission || typeof mission.id !== 'string')) throw new Error('Workspace catalog is incomplete.');
  const roots = [workspaceDir, path.join(runtimeDir, 'workspaces')];
  for (const project of state.projects) {
    if (project.root) {
      if (typeof project.root !== 'string' || !path.isAbsolute(project.root)) throw new Error('Project root is not absolute.');
      roots.push(path.join(project.root, '.operator-studio', 'workspaces'));
    }
  }
  for (const mission of state.missions) {
    const project = state.projects.find(item => item.id === mission.projectId);
    if (!project) throw new Error('Mission Project is unavailable.');
    const projectRoot = mission.projectRoot || project.root || '';
    if (projectRoot && (typeof projectRoot !== 'string' || !path.isAbsolute(projectRoot))) throw new Error('Mission Project root is not absolute.');
    roots.push(workspaceDirForMission(mission.id, mission.repository || project.repository || '', projectRoot));
  }
  if (state.agent?.cwd) {
    if (typeof state.agent.cwd !== 'string' || !path.isAbsolute(state.agent.cwd)) throw new Error('Agent Workspace is not absolute.');
    roots.push(state.agent.cwd);
  }
  return [...new Set(roots.map(root => path.resolve(root)))];
};
const verifySharedMaterials = createSharedMaterialReview({
  artifactPath: process.env.OPERATOR_SHARED_MATERIAL_REVIEW_FILE,
  artifactSha256: process.env.OPERATOR_SHARED_MATERIAL_REVIEW_SHA256,
  evidenceRoot: path.join(runtimeDir, 'experiences', 'material-review-evidence'),
  readWorkspaceRoots: readKnowledgeWorkspaceRoots,
});
const experienceService = createExperienceService({ repository: experienceRepository, now: () => new Date().toISOString(), createId: () => 'exp-' + randomUUID(),
  ...(verifySharedMaterials ? { verifySharedMaterials } : {}),
});
const experienceVerifierFactory = acceleratorBackend?.id === 'local-metax-c500' ? createMetaxC500ExperienceVerifier
  : localC500Config.kind === 'local-shared-gpu' ? createSharedGpuExperienceVerifier : null;
const sharedGpuExperienceVerifier = experienceVerifierFactory && executionPackageStore && sharedGpuPackageAdapter
  ? experienceVerifierFactory({ executionPackageStore, packageAdapter: sharedGpuPackageAdapter, readTask: (taskId) => operatorTestQueue.readTask(taskId) }) : null;
const cpuExperienceVerifier = typeof localBackend?.verifyRecordedCpuExecution === 'function'
  ? createCpuExperienceVerifier({ readTask: taskId => operatorTestQueue.readTask(taskId),
    verifyRecordedCpuExecution: input => localBackend.verifyRecordedCpuExecution(input) }) : null;
const knowledgeSelectionPolicyVersion = process.env.OPERATOR_KNOWLEDGE_SELECTION_POLICY ?? WIKI_SELECTION_POLICY_VERSION;
if (![WIKI_SELECTION_POLICY_VERSION, UNIFIED_KNOWLEDGE_POLICY_VERSION].includes(knowledgeSelectionPolicyVersion)) {
  throw Object.assign(new Error('Unsupported configured knowledge selection policy.'), { code: 'EXPERIENCE_INVALID' });
}
const roundExperienceService = createRoundExperienceService({
  selectionPolicyVersion: knowledgeSelectionPolicyVersion,
  experienceService, timers: { setTimeout, clearTimeout },
  readPendingCandidate: reference => pendingCandidateStore.read(reference),
  readKnowledgeSource: async ({state,mission}) => {
    const paths=[...new Set(['entrypoint','candidate','dependency'].flatMap(role=>sourceFilesForRole(mission,role))
      .map(file=>file.path))].sort();
    if(!paths.length) return [];
    const workspace=workspaceDirForMission(mission.id,mission.repository,mission.projectRoot);
    let exists;
    try { exists=(await stat(workspace)).isDirectory(); }
    catch(error) { if(error.code!=='ENOENT') throw error; exists=false; }
    let files,origin;
    if(exists) {
      const observed=await workspaceManager.captureCandidateSource({workspace,requiredFiles:paths,readOnly:true});
      files=paths.map(name=>({path:name,text:observed.sourceFiles[name]}));origin='observed-workspace';
    } else {
      const project=state.projects?.find(item=>item.id===mission.projectId);
      if(project?.sourceImport?.mode!=='working-tree-snapshot') return [];
      const imported=await workspaceManager.readImportedSource({project,paths});
      files=imported.files.map(file=>({path:file.path,text:Buffer.from(file.content,'base64').toString('utf8')}));origin='project-import';
    }
    return buildKnowledgeSourceSnippets(files.map(file=>({...file,
      sourceDigest:contentDigest(Buffer.from(file.text,'utf8'))})),{origin});
  },
  preflightTimeoutMs: Math.min(acceleratorProbeLimitMs, packageInspectionTimeoutMs),
  ...(experienceVerifierFactory && sharedGpuEnvironmentResolver
    && typeof executionPackageStore?.verifyRecordedExecution !== 'function' ? {
    prepareObservationEvidence: createSharedGpuExperiencePreflight({
      environmentResolver: sharedGpuEnvironmentResolver, environmentId: packagePort.environmentId,
    }),
  } : {}),
  // 未配置时完全不传该键，保持默认部署的构造参数与行为不变。
  ...(experienceCondition === undefined ? {} : { experienceCondition }),
  resolveAccess: ({ state, mission }) => {
    if (!state.projects?.some((project) => project.id === mission.projectId)) throw Object.assign(new Error('The Mission owning Project is unavailable for experience retrieval.'), { code: 'ROUND_EXPERIENCE_ACCESS_INVALID', status: 409 });
    return { projectId: mission.projectId, ...missionProjectState.readProjectKnowledgeAccess(state, mission.projectId) };
  },
  // Real fixed CPU execution revalidates original local artifacts. Custom,
  // legacy, mock and simulation modes have no such host verification port.
  verifyObservationEvidence: async (input) => sharedGpuExperienceVerifier
    ? sharedGpuExperienceVerifier(input)
    : cpuExperienceVerifier ? cpuExperienceVerifier(input) : ({ verified: false, code: 'EXECUTION_PACKAGE_EVIDENCE_UNAVAILABLE' }),
});
const commandJournal = createCommandJournal({ filePath: path.join(runtimeDir, 'command-journal.jsonl') });
const stateRepository = createStateRepository({
  load: (options = {}) => timedRuntime('state.load', null, () => (options.recover ? loadPersistedState : readPersistedState)({ ...options, commandJournal, applyRegistry: commandRegistry })),
  save: state => timedRuntime('state.save', state, () => savePersistedState(state)),
  clone: state => timedRuntimeSync('state.clone', state, () => state == null ? state : structuredClone(state)),
});
const observedMissionState = !runtimeTimingEnabled ? missionProjectState : { ...missionProjectState,
  createMissionRuntimeView: (state, missionId) => timedRuntimeSync('scope.view', { activeMissionId: missionId, stateVersion: state.stateVersion }, () => missionProjectState.createMissionRuntimeView(state, missionId)),
  mergeMissionRuntimeView: (state, view) => timedRuntimeSync('scope.merge', view, () => missionProjectState.mergeMissionRuntimeView(state, view)),
};
const missionRuntimeScope = createMissionRuntimeScope({ missionState: observedMissionState, persistState: stateRepository.persist });
const runRuntimeExclusive = (label, operation) => {
  if (!runtimeTimingEnabled) return stateRepository.runExclusive(operation);
  const queuedAt = new Date().toISOString(), queued = performance.now();
  return stateRepository.runExclusive(() => {
    emitRuntimeTiming('writer.wait', null, queuedAt, queued, 'completed');
    return timedRuntime('writer.' + label, null, operation);
  });
};
const persistState = missionRuntimeScope.persist;
const json = createJsonResponder(bridge);
const executionInspector = createExecutionEnvironmentInspector({ rootDir, environment: process.env });
const agentBackendInspector = createAgentBackendInspector({ environment: process.env });
const nvidiaExecutionCapability = TARGET_CAPABILITIES.find(item => item.id === 'local-shared-gpu');
const executionSettingsService = createExecutionSettingsService({
  store: createExecutionSettingsStore({ file: path.join(dataDir, 'execution-settings.json') }),
  effective: { ...executionSettingsFromEnvironment(process.env), hardwareDisabled: process.env.OPERATOR_HARDWARE_DISABLED === '1',
    configurationDigest: process.env.OPERATOR_EXECUTION_CONFIG_DIGEST || null },
  disabledReason: executionSettingsDisabledReason(process.env),
  inspect: input => executionInspector.inspect(input), discover: input => executionInspector.discover(input),
  detectDevice: () => executionInspector.detectDevice(),
  ...(executionSlot ? { applySettings: async settings => {
    try {
      const previous = executionSlot.current();
      const context = previous.effective.backendId === settings.backendId && previous.effective.pythonExecutable === settings.pythonExecutable
        ? previous : await executionSlot.replace({ build: () => buildSharedGpuContext(settings),
        register: tool => operatorTestQueue.registerBackend({ backendId: localC500Config.kind, serviceClient: testResourceGuard.wrapBackend(tool) }) });
      bridge.executionConfigurationDigest = context.effective.configurationDigest;
      return { applied: true, effective: context.effective };
    } catch (error) {
      if (error.code === 'OPERATOR_TEST_BACKEND_BUSY') return { applied: false, reason: error.message };
      throw error;
    }
  } } : {}),
  capabilities: { implementedLanguages: nvidiaExecutionCapability.implementedLanguages,
    qualificationLanguages: nvidiaExecutionCapability.qualificationLanguages },
});
const executionSettingsRoutes = createExecutionSettingsRoutes({ json, readJson, executionSettings: executionSettingsService });
const assertExecutionConfigured = ({ mission }) => localC500Config.kind === 'local-shared-gpu'
  ? executionSettingsService.assertForMission(mission) : undefined;
const guardReferenceExecutionStart = async (state, mission) => {
  if (mission.executionMode === 'generate-only' || localC500Config.kind !== 'local-shared-gpu') return;
  await assertExecutionConfigured({ mission });
  // Reuse the existing serialized, identity-bound environment/qualification path.
  // Metadata alone never admits hardware execution or starts a paid Agent.
  await sharedGpuEnvironmentResolver.resolve(packagePort.environmentId, {
    implementationLanguage: normalizeOperatorLanguage(mission.implementation).id, refresh: false,
  });
};
let agentConfigurationRestartUntil = 0;
const agentConnectionsRoutes = createAgentConnectionsRoutes({ json, readJson,
  agentConnections: createAgentConnectionsService({
    store: createAgentConnectionsStore({ file: path.join(dataDir, 'agent-connections.json') }),
    catalog: createAgentProviderCatalog(), newId: randomUUID,
    disabledReason: agentSettingsDisabledReason(process.env),
  }),
});
const agentSettingsRoutes = createAgentSettingsRoutes({ json, readJson,
  agentSettings: createAgentSettingsService({
    store: createAgentSettingsStore({ file: path.join(dataDir, 'agent-settings.json') }),
    effective: agentSettingsFromEnvironment(process.env),
    disabledReason: agentSettingsDisabledReason(process.env),
    discoverBackends: () => agentBackendInspector.discover(),
    readRuntime: readPersistedState, readTasks: () => operatorTestQueue.readTasks(),
    beginApplication: () => { agentConfigurationRestartUntil = Date.now() + 10000; },
  }),
});
const testBackendDescriptor = localC500Config.enabled
  ? localC500Config
  : { kind: 'operator-test-service', liveHardware: false };
const systemRoutes = createSystemRoutes({
  json,
  describeRuntime: () => retirementOnly ? readPersistedState().then(state => state.runtime) : agentRuntime.describe(),
  testBackend: testBackendDescriptor,
  readJson,
  targetQualification: (acceleratorBackend || localC500Config.kind === 'local-shared-gpu') && !remoteExecution ? createTargetQualificationService({ qualify: async options => {
    // The local resolver guards fresh probes after checking its bound cache.
    // Delegated container resolvers retain their existing outer resource guard.
    if (inContainerExecution) await testResourceGuard.beforeProbe();
    let implementationLanguage = options.implementationLanguage;
    if (!acceleratorBackend && !implementationLanguage) {
      const state = await loadRuntimeState();
      implementationLanguage = normalizeOperatorLanguage(state.missions?.find(mission => mission.id === state.activeMissionId)?.implementation).id;
    }
    if (!acceleratorBackend && !inContainerExecution) await executionSettingsService.assertForMission({
      executionMode: 'iterate', implementation: { id: implementationLanguage || 'pytorch-python' },
    });
    const environment = await sharedGpuEnvironmentResolver.resolve(packagePort.environmentId,
      { ...options, ...(!acceleratorBackend ? { implementationLanguage } : {}) });
    if (!acceleratorBackend) {
      const qualification = environment.implementationQualification;
      return { backendId: 'local-shared-gpu', implementationLanguage, status: qualification ? 'implementation_qualified' : 'not_required',
        ready: Boolean(qualification), deviceProbed: Boolean(qualification), publishable: false,
        ...(qualification ? { qualification } : {}), environment };
    }
    return { backendId: acceleratorBackend.id, status: 'device_qualified', ready: true, deviceProbed: true, publishable: false, environment };
  } }) : null,
});
const targetExecution = inContainerExecution || remoteExecution;
const remoteTargetRoutes = targetExecution ? createAscendRemoteRuntimeRoutes({ remote: targetExecution, json, readJson }) : null;
const filesystemService = createFilesystemService({ picker: nativeDirectoryPicker });
const filesystemRoutes = createFilesystemRoutes({ json, readJson, filesystem: filesystemService });
const projectsService = createProjectsService({
  projectState: missionProjectState,
  loadState: () => loadRuntimeState(),
  persistState,
  ensureProjectLayout,
  workspaceDirForMission,
  workspace: workspaceManager,
  filesystem: { directoryExists, mkdir, readFile, readdir, rename },
  guardMutation: (...args) => guardMutation(...args),
  createWorkflowRecoveryState,
  addAuditEvent,
  ensureMissionWorkspace,
  rebuildMissionWorkspaceFromRepository,
});
const projectRoutes = createProjectRoutes({ json, readJson, projects: projectsService });
const missionsService = createMissionsService({
  ...(inContainerExecution?.config.reviewedCandidate ? {creationIdentity:async({state})=>{
    if(state.missions?.length)throw Object.assign(new Error('Reviewed deployment permits one fresh Mission.'),{code:'REVIEWED_CANDIDATE_REJECTED',status:409});
    return {missionId:inContainerExecution.config.reviewedCandidate.missionId};
  }} : {}),
  missionState: missionProjectState,
  ...(experimentIsolation ? { bindExperiment: async ({ state, mission }) => bindMissionExperiment({
    state, mission, isolation: experimentIsolation, repository: await experienceRepository.read(),
  }) } : {}),
  loadState: () => loadRuntimeState(),
  persistState,
  ensureMissionWorkspace,
  validateMissionBudgetInput: (...args) => validateMissionBudgetInput(...args),
});
const missionRoutes = createMissionRoutes({ json, readJson, missions: missionsService });
const executionPackageRoutes = createExecutionPackageRoutes({ json, readJson, imports: executionPackageImportService });
const missionQuery = createMissionQueryService({ missionState: missionProjectState, loadState: () => loadRuntimeState(), persistState });
const missionQueryRoutes = createMissionQueryRoutes({ json, missionQuery, streamEvents: (...args) => streamMissionEvents(...args) });
const iterationTraceService = createIterationTraceService({ readState: () => loadRuntimeState(), traceStore: iterationTraceStore });
const iterationTraceRoutes = createIterationTraceRoutes({ json, traces: iterationTraceService });
const semanticService = createSemanticService({ loadState: () => loadRuntimeState(), persistState, guardMutation: (...args) => guardMutation(...args), appendRuntimeEvent, addAuditEvent });
const semanticRoutes = createSemanticRoutes({ json, readJson, semantic: semanticService });
const serveStatic = createStaticFileHandler({ distDir, serveWeb, json });

const inferMissionMatrix = (mission = {}, fallback = {}) => {
  const text = `${mission.title || ''} ${mission.goal || ''} ${(mission.hardware || []).join(' ')}`.toLowerCase();
  // Explicit inputs own the target. Descriptive text can mention other devices
  // or contain incidental identifiers (for example 37cfe910c424). Preserve any
  // matrix/hardware conflict for existing admission; do not silently repair it.
  const environments = Array.isArray(fallback.environments) && fallback.environments.length
    ? fallback.environments
    : Array.isArray(mission.hardware) && mission.hardware.length
      ? mission.hardware
      : /iluvatar|天数|mr-v100|gpu-iluvatar-mainstream/.test(text)
        ? ['gpu-iluvatar-mainstream']
        : /ascend|昇腾|910/.test(text)
          ? ['npu-ascend-910']
          : ['gpu-iluvatar-mainstream'];
  const shape = !isStrictZeroSourceMission(mission) && /paged[_\s-]*attention|paged attention/i.test(`${mission.title || ''} ${mission.goal || ''}`)
    ? { batch: 1, num_heads: 4, seq_len: 128, head_dim: 1024 }
    : fallback.shape || mission.upstream?.case || undefined;
  return {
    ...structuredClone(fallback || {}),
    environments,
    stages: Array.isArray(fallback.stages) && fallback.stages.length ? fallback.stages : ['Correctness', 'Full Benchmark'],
    warmup: Number(fallback.warmup || 50),
    repeats: Number(fallback.repeats || 200),
    correctnessCases: Number(fallback.correctnessCases || 24),
    ...(shape ? { shape } : {}),
  };
};

const hasSourceContent = async (sourceRoot) => {
  if (!sourceRoot) return false;
  try {
    const entries = await readdir(sourceRoot).catch(() => []);
    // 残留在注册表里的临时克隆目录不算内容：否则一次失败获取会让空注册表看起来已经就绪。
    return entries.filter((name) => name !== '.git' && !isAcquiringSourceDirectory(name)).length > 0;
  } catch { return false; }
};

const runtimeQueryService = createRuntimeQueryService({
  loadState: () => loadRuntimeState(),
  ensureMissionWorkspace,
  inspectWorkspace: (...args) => workspaceManager.inspect(...args),
  inspectSources: (...args) => workspaceManager.inspectSources(...args),
  preflightAgent: (...args) => agentRuntime.preflight(...args),
  ...(targetExecution ? { inspectTestBackend: () => targetExecution.readiness() } : {}),
  inspectSourceContent: hasSourceContent,
  artifactDirForMission,
  isStrictZeroSourceMission,
  isSimulationRuntime: () => agentRuntime.mode === 'reference-fixture' && localC500Config.simulation,
  presentWorkspacePath: (workspace) => path.relative(rootDir, workspace).replaceAll('\\', '/'),
  workspaceFiles,
});
const runtimeQueryRoutes = createRuntimeQueryRoutes({ json, runtimeQuery: runtimeQueryService });
const buildRuntimePreflight = (mission, options) => runtimeQueryService.buildPreflight(mission, options);
const runtimeStateService = createRuntimeStateService({ loadState: () => loadRuntimeState(), persistState, resumeMissionState, normalizeMissionBudgetMs, assertTargetReady });
const runtimeStateRoutes = createRuntimeStateRoutes({ json, readJson, runtimeState: runtimeStateService });

const readMissionRunPy = async (missionId, repository, projectRoot = null, implementation = null, operatorProfile = null) => {
  const workspace = await ensureMissionWorkspace(missionId, repository, { projectRoot });
  const candidates = [
    path.join(workspace, 'run.py'),
    path.join(workspace, 'operator', 'run.py'),
  ];
  for (const filePath of candidates) {
    try {
      const source = path.relative(workspace, filePath).replaceAll('\\', '/');
      const adapter = normalizeOperatorLanguage(implementation);
      const allowedFiles = operatorProfile?.candidateContract?.allowedFiles || adapter.allowedFiles;
      const implementationFiles = {};
      for (const relativePath of allowedFiles.filter((file) => file !== source)) {
        try {
          implementationFiles[relativePath] = await readFile(path.join(workspace, relativePath), 'utf8');
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      return { content: await readFile(filePath, 'utf8'), source, implementationFiles };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return { content: null, source: null };
};

const streamMissionEvents = async (request, response, missionId, after = 0) => {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders?.();
  let closed = false;
  let busy = false;
  let nextSequence = Number.isFinite(after) ? after : 0;
  let lastRevision = '';
  let timer;

  const close = () => {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
  };
  request.on('close', close);
  response.on('close', close);

  const tick = async () => {
    if (closed || busy) return;
    busy = true;
    try {
      const state = await loadRuntimeState();
      const events = (state.runtimeEvents || []).filter((event) => event.missionId === missionId && event.sequence > nextSequence);
      for (const event of events) {
        if (!sse(response, 'runtime', event)) return close();
        nextSequence = Math.max(nextSequence, event.sequence || nextSequence);
      }
      const snapshotRevision = String(state.stateVersion ?? '') || state.updatedAt || `${state.agent?.runId || ''}:${state.benchmark?.status || ''}:${state.benchmark?.progress || 0}`;
      const recovery = state.workflowRecovery?.commandRecovery;
      const revision = JSON.stringify([snapshotRevision, recovery?.status, recovery?.failure?.code, recovery?.failure?.details?.commandId]);
      if (revision !== lastRevision) {
        lastRevision = revision;
        if (!sse(response, 'state', { missionId, state })) return close();
      }
    } catch (error) {
      if (!closed) sse(response, 'error', { code: error.code || 'RUNTIME_STREAM_ERROR', message: error.message });
    } finally {
      busy = false;
    }
  };

  sse(response, 'ready', { missionId, nextSequence });
  await tick();
  if (!closed) timer = setInterval(tick, 500);
};

const { guardMutation, hasMissionBudgetInput, validateMissionBudgetInput, guardSupportedRuntimeAction, guardWorkflowTransition, interventionOutcomeMeta, adoptCandidateState } = createWorkflowCommandPolicy({ addAuditEvent, agentRuntime, appendRuntimeEvent, createCurrentBestState, createDecisionReviewState, isManagedWorkspaceRuntimeMode, markCandidateAccepted, normalizeMissionBudgetMs });

// 准备端口由冻结的公共 factory 构造；组合根只注入可信 store、adapter 身份与它自己的端口映射。
// 语言、环境与入口文件名随适配器走，准备层不再写死 Python/NVIDIA 组合。
const prepareExecutionPackage = executionPackageStore
  ? createBenchmarkPackagePreparer({ executionPackageStore, packageAdapter: packageAdapterIdentity, packagePort, preparationTimeoutMs: Number(process.env.OPERATOR_PACKAGE_PREPARATION_TIMEOUT_MS ?? 30000) })
  : null;



const resetService = createResetService({ guardSupportedRuntimeAction, resetFixtureData });
const resetRoutes = createResetRoutes({ json, reset: resetService });




// 命令注册表：keyFor（幂等键）、prepare（外部副作用，返回 payload+result）、apply（纯状态变换）、isApplied（去重精确化）。
// apply 必须是纯状态函数：崩溃恢复 reconcile 会用它重放，绝不能再次触发 spawn/提交/文件写入。
const pendingCandidateStore = createPendingCandidateStore({ artifactDirForMission: async (missionId) => {
  const snapshot = await readPersistedState();
  const mission = snapshot.missions?.find((item) => item.id === missionId);
  if (!mission) throw Object.assign(new Error('Pending candidate Mission is unavailable.'), { code: 'PENDING_CANDIDATE_MISSION_NOT_FOUND', status: 404 });
  return artifactDirForMission(mission.id, mission.repository, mission.projectRoot);
} });
const freezeCandidateSource = async ({ state, mission, candidate }) => {
  const workspace = await ensureMissionWorkspace(state.activeMissionId);
  const diff = await workspaceManager.captureDiff(workspace, { readOnly: true });
  return pendingCandidateStore.freeze({ state, mission, candidate, workspace, diff });
};
// Bind immediately after retention, before advance can archive/reset the benchmark.
const runAutomaticAdoptionWithSource = (state, ...args) => {
  const adopted = runAutomaticAdoption(state, ...args);
  bindAutomaticBestCandidate(adopted);
  return adopted;
};
const agentCommands = createAgentCommands({ addAuditEvent, agentRuntime, appendRuntimeEvent, artifactDirForMission, baselineDirForMission, buildRuntimePreflight, assertTargetReady, createWorkspaceCheckpoint, hashKey, isManagedWorkspaceRuntimeMode, isStrictZeroSourceMission, mkdir, path, researchDirForMission, resetMissionRunState, resetMissionWorkspace, selectResearchBaselineSource, selectResearchDirection, startAgentRun, roundExperience: roundExperienceService, restoreRejectedRound: input => roundRecoveryService.restoreRejectedRound(input), restoreReferenceStart: input => roundRecoveryService.restoreReferenceStart(input) });
const reviewedCandidateIntake = inContainerExecution?.config.reviewedCandidate ? createReviewedCandidateIntake({
  approval:inContainerExecution.config.reviewedCandidate,control:inContainerExecution.paths.control,
  assertDeployment:inContainerExecution.assert,workspaceManager,ensureMissionWorkspace,createWorkspaceCheckpoint}) : null;
const verifySourceReuse = input => verifyReferenceReuse({ ...input,
  readProjectImport: (state, selector) => readProjectImportSourceReference(state, selector, workspaceManager.readImportedSource),
  readBestCandidate: (state, missionId) => readCurrentBestSourceReference(state, missionId, pendingCandidateStore.read),
  readFrozenCandidate: (state, missionId, manifestDigest) => readFrozenCandidateSourceReference(state, missionId, manifestDigest,
    pendingCandidateStore.read, operatorTestQueue.readTask),
  observeWorkspace: async (missionId, document, state) => {
    const mission = state.missions.find(item => item.id === missionId);
    if (!mission) throw Object.assign(new Error('Source validation Workspace owner is missing.'), { code: 'REFERENCE_REUSE_REJECTED', status: 409 });
    return workspaceManager.captureCandidateSource({
      workspace: workspaceDirForMission(mission.id, mission.repository, mission.projectRoot),
      requiredFiles: document.bundle.files.map(file => file.path), readOnly: true });
  },
  readTask: operatorTestQueue.readTask });
const commandRegistry = Object.freeze({
  ...createReferencePreparationCommands({ agentRuntime, artifactDirForMission, mkdir, path, newId: randomUUID,
    readBaselineEnvironment: async () => {
      // Local metadata must never stand in for a remote accelerator's inventory.
      const backendId = localC500Config.kind;
      if (acceleratorBackend || inContainerExecution) return { backendId, packages: null };
      const pythonExecutable = executionSlot?.current().effective.pythonExecutable || process.env.OPERATOR_GPU_PYTHON || '';
      const inspection = await executionInspector.inspect({ pythonExecutable });
      return { backendId, packages: inspection.error ? null : inspection.packages };
    } }),
  ...createReviewedCandidateCommands({intake:reviewedCandidateIntake}),
  ...createReviewedFeedbackCommands({intake:reviewedCandidateIntake,readTask:operatorTestQueue.readTask,
    verifyFrozen:async(state,reference)=>{
      const bundle=await pendingCandidateStore.read(reference);
      const workspace=await ensureMissionWorkspace(state.activeMissionId);
      const diff=await workspaceManager.captureDiff(workspace,{readOnly:true});
      await pendingCandidateStore.verifyWorkspace(reference,{workspace,diff});
      return bundle;
    }}),
  ...createPendingAttemptCommands({ missionState: missionProjectState, readPendingCandidate: pendingCandidateStore.read,
    readTask: operatorTestQueue.readTask, workspace: createPendingAttemptWorkspace({ readPendingCandidate: pendingCandidateStore.read,
      workspaceForMission: mission => workspaceDirForMission(mission.id, mission.repository, mission.projectRoot), git: workspaceManager.snapshotGit }) }),
  ...createMissionContinuationCommands({ missionState: missionProjectState, readPendingCandidate: pendingCandidateStore.read,
    assertCreationAllowed: () => { if (inContainerExecution?.config.reviewedCandidate) throw Object.assign(new Error('Reviewed deployment permits only its original approved Mission.'), { code: 'REVIEWED_CANDIDATE_REJECTED', status: 409 }); },
    ...(experimentIsolation ? { bindExperiment: async ({ state, mission }) => bindMissionExperiment({
      state, mission, isolation: experimentIsolation, repository: await experienceRepository.read(),
    }) } : {}),
    readBestCandidate: (state, missionId) => readCurrentBestSourceReference(state, missionId, pendingCandidateStore.read),
    readTask: operatorTestQueue.readTask, workspace: createPendingAttemptWorkspace({ readPendingCandidate: pendingCandidateStore.read,
      workspaceForMission: mission => workspaceDirForMission(mission.id, mission.repository, mission.projectRoot), git: workspaceManager.snapshotGit }) }),
  ...createCandidateCommands({ addAuditEvent, agentRuntime, appendRuntimeEvent, applyCandidatePatch, artifactDirForMission, createDecisionReviewState, createWorkspaceCheckpoint, ensureMissionWorkspace, isManagedWorkspaceRuntimeMode, mkdir, path, restoreWorkspaceCheckpoint, rootDir, workspaceManager, writeFile, freezePendingCandidate: pendingCandidateStore.freeze, verifySourceReuse }),
  ...createBenchmarkCommands({ addAuditEvent, appendRuntimeEvent, baselineMatchesMatrix, createSemanticTaskBinding, hashKey, isFixedOperatorMission, localC500Config, missionShapeKeyFor, normalizeBaselineKind, operatorTestQueue, prepareExecutionPackage, freezeCandidateSource, verifySourceReuse,
    readDiagnosticComparison: input => readDiagnosticComparisonSource(input, workspaceManager.readImportedSource),
    readPendingCandidate: pendingCandidateStore.read, timeoutSeconds: Number(process.env.OPERATOR_LOCAL_C500_TIMEOUT_SECONDS || 600), readMissionRunPy, resolveBaselineRunPlan }),
  ...createDecisionCommands({ addAuditEvent, adoptCandidateState, appendRuntimeEvent, createDecisionReviewState, hasMissionBudgetInput, interventionOutcomeMeta, normalizeMissionBudgetMs, restoreWorkspaceCheckpoint, runAutomaticAdoption: runAutomaticAdoptionWithSource, validateMissionBudgetInput, workspaceManager }),
  ...agentCommands,
  ...createPendingFeedbackCommands({ runCommand: agentCommands.runs, readTask: operatorTestQueue.readTask,
    roundExperience: roundExperienceService,
    readPendingCandidate: pendingCandidateStore.read, verifyWorkspace: pendingCandidateStore.verifyWorkspace,
    captureDiff: workspaceManager.captureDiff, workspaceForMission: async missionId => {
      const state = await readPersistedState();
      const mission = state.missions?.find(item => item.id === missionId);
      if (!mission) throw Object.assign(new Error('Mission 不存在。'), { code: 'MISSION_NOT_FOUND', status: 404 });
      return workspaceDirForMission(mission.id, mission.repository, mission.projectRoot);
    } }),
});

// 循环驱动依赖：advanceIteration 编排器通过 deps 拿到 agentRuntime 能力与目录函数。
const researchService = createResearchService({ missionState: missionProjectState, loadState: () => loadRuntimeState(), persistState, executeCommand, journal: commandJournal, registry: commandRegistry, agentRuntime, guardMutation: (...args) => guardMutation(...args) });
const researchRoutes = createResearchRoutes({ json, readJson, research: researchService });
const runService = createRunService({ nowMs: Date.now, missionState: missionProjectState, loadState: () => loadRuntimeState(), persistState, executeCommand, journal: commandJournal, registry: commandRegistry, agentRuntime, buildRuntimePreflight, assertTargetReady: input => assertTargetReady({ ...input, refresh: false }), assertExecutionConfigured, guardMutation: (...args) => guardMutation(...args), assertMissionIntent, isStrictZeroSourceMission, isFixedOperatorMission, selectResearchBaselineSource });
const runRoutes = createRunRoutes({ json, readJson, runs: runService });
const reviewActionService = createReviewActionService({ loadState: () => loadRuntimeState(), persistState, executeCommand, journal: commandJournal, registry: commandRegistry, guardSupportedRuntimeAction, guardMutation: (...args) => guardMutation(...args), guardWorkflowTransition, assertTargetReady });
const reviewActionRoutes = createReviewActionRoutes({ json, readJson, actions: reviewActionService });
const decisionService = createDecisionService({ loadState: () => loadRuntimeState(), persistState, executeCommand, journal: commandJournal, registry: commandRegistry, guardSupportedRuntimeAction, guardMutation: (...args) => guardMutation(...args), guardWorkflowTransition });
const decisionRoutes = createDecisionRoutes({ json, readJson, decisions: decisionService });
const candidateValidationService = createCandidateValidationService({ verifySourceReuse, loadState: () => loadRuntimeState(), persistState, executeCommand, journal: commandJournal, registry: commandRegistry, guardSupportedRuntimeAction, guardMutation: (...args) => guardMutation(...args), guardWorkflowTransition, readPendingCandidate: pendingCandidateStore.read });
const candidateValidationRoutes = createCandidateValidationRoutes({ json, readJson, workflow: candidateValidationService });
const missionContinuations = createMissionContinuationService({ loadState: () => loadRuntimeState(), persistState,
  executeCommand, journal: commandJournal, registry: commandRegistry });
const missionContinuationRoutes = createMissionContinuationRoutes({ json, readJson, continuations: missionContinuations });
const baselineService = createBaselineService({ loadState: () => loadRuntimeState(), persistState, executeCommand, journal: commandJournal, registry: commandRegistry, guardMutation: (...args) => guardMutation(...args), guardWorkflowTransition });
const baselineRoutes = createBaselineRoutes({ json, readJson, baseline: baselineService });
const referencePreparationService = createReferencePreparationService({ loadState: () => loadRuntimeState(), persistState, executeCommand, journal: commandJournal, registry: commandRegistry,
  revalidateMaterializer: input => agentRuntime.revalidateBaselineMaterialization(input), guardExecutionStart: guardReferenceExecutionStart,
  startRun: ({ state, missionId, goal }) => runService.start(missionId, { goal, startDraft: true }, { state }),
  readCurrentState: () => missionRuntimeScope.current() || loadRuntimeState() });
const referencePreparationRoutes = createReferencePreparationRoutes({ json, readJson, referencePreparation: referencePreparationService });
// Source inspection is file-only: another Mission may own the GPU at submission.
// The existing dispatch admission still detects environment/artifact drift later.
const validateAnalysisSource = async ({ sourceTask, mission }) => {
  if (!executionPackageStore) return { verified: false };
  const payload = sourceTask.payload, result = sourceTask.result;
  const { manifest, testSpec } = await executionPackageStore.inspectSource(payload.packageDigest);
  const same = (left, right) => canonicalJson(left ?? null) === canonicalJson(right ?? null);
  if (manifest.binding.missionId !== mission.id || manifest.binding.workspaceId !== payload.workspaceId
    || manifest.binding.candidateId !== payload.candidate?.id || manifest.binding.candidateDigest !== payload.candidate?.digest
    || manifest.environment.digest !== payload.environmentDigest || manifest.acceptance.digest !== payload.acceptanceDigest
    || !same(manifest.target, payload.target) || !same(testSpec, payload.matrix?.testSpec)
    || manifest.acceptance.semanticDigest !== payload.semanticBinding?.semanticDigest
    || (result.semanticBinding != null && !same(result.semanticBinding, payload.semanticBinding))
    || ['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest', 'acceptanceDigest', 'workspaceId']
      .some(key => !payload[key] || result.executionPackage?.[key] !== payload[key])) return { verified: false };
  const files = manifest.layers.flatMap(layer => layer.files);
  const readEntry = async name => {
    const descriptor = files.find(file => file.path === name);
    if (!descriptor) throw Object.assign(new Error('Analysis source entrypoint is missing.'), { code: 'ANALYSIS_SOURCE_INVALID', status: 409 });
    const bytes = await executionPackageStore.readBlob(descriptor.digest), text = bytes.toString('utf8');
    if (!bytes.equals(Buffer.from(text, 'utf8')) || bytes.length !== descriptor.size || contentDigest(bytes) !== descriptor.digest)
      throw Object.assign(new Error('Frozen analysis source changed.'), { code: 'ANALYSIS_SOURCE_INVALID', status: 409 });
    return text;
  };
  const runPy = await readEntry(manifest.entrypoints.candidate), oracleRunPy = await readEntry(manifest.entrypoints.acceptance);
  return { verified: contentDigest(runPy) === result.measurementBinding?.candidateSourceDigest
    && contentDigest(oracleRunPy) === result.measurementBinding?.oracleDigest, runPy, oracleRunPy,
    entrypoints: { candidate: manifest.entrypoints.candidate, acceptance: manifest.entrypoints.acceptance } };
};
const operatorTestService = createOperatorTestService({
  queue: { path: operatorTestQueue.path, list: operatorTestQueue.readTasks, get: operatorTestQueue.readTask,
    cancel: operatorTestQueue.cancel, submit: operatorTestQueue.submit, findByRequestId: operatorTestQueue.findByRequestId },
  readState: readPersistedState, backend: localC500Config,
  missionView: (state, missionId) => missionProjectState.createMissionRuntimeView(state, missionId), validateAnalysisSource,
  prepareReferenceAnalysis: input => executionPackageStore.prepareReferenceAnalysis(input),
});
const operatorTestRoutes = createOperatorTestRoutes({ json, readJson, operatorTests: operatorTestService });
const missionControlService = createMissionControlService({ missionState: missionProjectState, loadState: () => loadRuntimeState(), persistState, agentRuntime, operatorTestQueue, appendRuntimeEvent, addAuditEvent,
  ...(retirementOnly ? { prepareJobLossRetirement: async ({ missionId, runId }) => {
    if (retirementOnly.expectedIdentity?.missionId !== missionId || retirementOnly.expectedIdentity.runId !== runId)
      throw Object.assign(new Error('Only the explicitly approved Mission/run is permitted.'), { code: 'JOB_LOSS_AUTHORIZATION_REQUIRED', status: 409 });
    return retirementOnly;
  } } : {}) });
const missionControlRoutes = createMissionControlRoutes({ json, readJson, missionControl: missionControlService });
const knowledgeService = createKnowledgeService({ loadState: () => loadRuntimeState(), persistState, guardMutation: (...args) => guardMutation(...args), appendRuntimeEvent, addAuditEvent });
const knowledgeRoutes = createKnowledgeRoutes({ json, readJson, knowledge: knowledgeService });
const experienceApiService = createExperienceApiService({
  loadState: () => loadRuntimeState(), experiences: experienceService,
  resolveAccess: ({ state, project }) => missionProjectState.readProjectKnowledgeAccess(state, project.id),
  resolveProbeQuery: async ({ projectId, query }) => {
    if (Object.keys(query).some(key => !['missionId', 'roundId'].includes(key)) || query.missionId === 'knowledge-probe') return query;
    const state = await loadRuntimeState();
    const mission = state.missions?.find(item => item.id === query.missionId && item.projectId === projectId);
    if (!mission) throw Object.assign(new Error('The requested Mission is unavailable in this Project.'), { code: 'EXPERIENCE_NOT_FOUND', status: 404 });
    const view = missionProjectState.createMissionRuntimeView(state, mission.id);
    const bound = view.missions.find(item => item.id === mission.id);
    return roundExperienceService.buildQueryWithSource({ state: view, mission: bound, roundId: query.roundId });
  },
});
const experienceRoutes = createExperienceRoutes({ json, readJson, experiences: experienceApiService });
const sourceService = createSourceService({ readdir, stat, path, workspaceManager });
// 来源获取端口：clone/fetch 只在迭代推进路径执行，不在状态投影里执行。
// 具体获取实现由组合根注入，application 层不直接依赖 agent-runtime。
const sourceAcquisitionService = createSourceAcquisitionService({
  agentRuntime, readdir, acquireSelectedSources,
  sourceMirrorPolicy: () => loadSourceMirrorPolicy({ configPath: process.env.OPERATOR_SOURCE_MIRROR_CONFIG }),
});
const iterationResearchService = createIterationResearchService({ mkdir, agentRuntime, isManagedWorkspaceRuntimeMode });
const roundRecoveryService = createRoundRecoveryService({ isManagedWorkspaceRuntimeMode, restoreWorkspaceCheckpoint, captureDiff: (...args) => workspaceManager.captureDiff(...args),
  createWorkspaceCheckpoint, readPendingCandidate: pendingCandidateStore.read, verifyPendingCandidateWorkspace: pendingCandidateStore.verifyWorkspace,
  replaceWorkspaceDiff: input => workspaceManager.replaceWorkspaceDiff(input) });
const roundArtifactGuard = createRoundArtifactGuard({ isStrictZeroSourceMission,
  ...(executionPackageStore?.inspectSource ? { readBaselineTask: taskId => operatorTestQueue.readTask(taskId),
    inspectPackageSource: digest => executionPackageStore.inspectSource(digest),
    initialGenerationBinding: { adapter: packageAdapterIdentity, environmentId: packagePort.environmentId,
      target: acceleratorBackend?.target || sharedGpuEnvironment.target } } : {}) });
const agentRoundService = createAgentRoundService({ resetMissionRunState, resetMissionWorkspace, createWorkspaceCheckpoint, startAgentRun, appendRuntimeEvent, isManagedWorkspaceRuntimeMode, agentRuntime, roundExperience: roundExperienceService, nowMs: () => Date.now(), assertTargetReady, assertCpuGenerationReady: roundArtifactGuard.assertCpuGenerationReady });
const roundPreflightService = createRoundPreflightService({ settleGenerationAttemptBeforeStart, buildRuntimePreflight, assertTargetReady, assertCpuGenerationReady: roundArtifactGuard.assertCpuGenerationReady });
const mainRoundOrchestrationService = createMainRoundOrchestrationService({ agentRuntime, preflight: roundPreflightService, recovery: roundRecoveryService, artifactGuard: roundArtifactGuard, agentRound: agentRoundService, appendRuntimeEvent, addAuditEvent });
const baselineSourceService = createBaselineSourceService({ isFixedOperatorMission, isStrictZeroSourceMission, selectResearchBaselineSource, buildSemanticBaselineSource, inferAuthoritativeBaselineSource, isSemanticBaselineSource });
const benchmarkProjectionService = createBenchmarkProjectionService({ operatorTestQueue: { get: operatorTestQueue.readTask }, testServiceClient, applyOperatorTestSnapshot, artifactDirForMission, mkdir, writeFile, path, collectExperience: roundExperienceService.collect, preflightExperience: roundExperienceService.preflightCollection });
const repositoryAdoptionService = createRepositoryAdoptionService({ isManagedWorkspaceRuntimeMode, adoptPatch: (...args) => workspaceManager.adoptPatch(...args), runAutomaticAdoption: runAutomaticAdoptionWithSource, runKnowledgeMaintenance, appendRuntimeEvent });
const autopilotContextService = createAutopilotContextService({ isFixedOperatorMission, selectCandidate: selectAutopilotCandidate, autoTick: process.env.OPERATOR_AUTO_TICK === '0' ? '0' : '1' });
const autopilotCandidateActionService = createAutopilotCandidateActionService({ executeCommand, journal: commandJournal, saveState: persistState, registry: commandRegistry });
const autopilotValidationService = createAutopilotValidationService({ executeCommand, journal: commandJournal, saveState: persistState, registry: commandRegistry, inferMissionMatrix });
const materializerPolicyService = createMaterializerPolicyService();

const sourceRegistryIntegrityService = createSourceRegistryIntegrityService({ inspectSources: (...args) => workspaceManager.inspectSources(...args), appendRuntimeEvent });

const iterationPorts = {
  runtimeMode: agentRuntime.mode, agentBudgetMs: originalAgentRuntime.mainAgentBudgetMs,
  assertTargetReady,
  startResearch: async input => { await assertTargetReady(input); return iterationResearchService.startResearch(input); },
  cancelResearch: iterationResearchService.cancelResearch,
  registerSources: sourceService.registerSources,
  countSources: sourceService.countSources,
  countRunSources: sourceService.countRunSources,
  acquireSources: sourceAcquisitionService.acquireSources,
  inspectSourceIntegrity: sourceRegistryIntegrityService.inspect,
  startMainRound: mainRoundOrchestrationService.start,
  startBaseline: async input => { await assertTargetReady({ ...input, refresh: false }); return baselineOrchestrationService.start(input); },
  researchDirForMission,
};

const autopilotFixedProfileService = createAutopilotFixedProfileService({ isResearchAgentActive, startResearch: iterationPorts.startResearch, startMainRound: iterationPorts.startMainRound, researchDirForMission, appendRuntimeEvent });
const autopilotStrictSourceService = createAutopilotStrictSourceService({ isStrictZeroSourceMission, isResearchAgentActive, selectResearchBaselineSource, buildSemanticBaselineSource, startResearch: iterationPorts.startResearch, startBaseline: iterationPorts.startBaseline, startMainRound: iterationPorts.startMainRound, researchDirForMission });
const autopilotCandidateBaselineService = createAutopilotCandidateBaselineService({ isManagedWorkspaceRuntimeMode, startBaseline: iterationPorts.startBaseline, startResearch: iterationPorts.startResearch, researchDirForMission, agentRuntime, appendRuntimeEvent, addAuditEvent });
const baselineBenchmarkService = createBaselineBenchmarkService({ executeCommand, journal: commandJournal, saveState: persistState, registry: commandRegistry });
const baselineMaterializerCommandService = createBaselineMaterializerCommandService({ executeCommand, journal: commandJournal, saveState: persistState, registry: commandRegistry });
const baselineSourceInspectionService = createBaselineSourceInspectionService({ inspectSources: (...args) => workspaceManager.inspectSources(...args), appendRuntimeEvent });
const baselineMaterializerRecoveryService = createBaselineMaterializerRecoveryService({ consumeWorkflowRecoveryBudget, startResearch: iterationPorts.startResearch, researchDirForMission, appendRuntimeEvent });
const baselineOrchestrationService = createBaselineOrchestrationService({ inferMissionMatrix, isFixedOperatorMission, isStrictZeroSourceMission, isResearchAgentActive, sourceService: baselineSourceService, sourceInspection: baselineSourceInspectionService, materializerPolicy: materializerPolicyService, materializerRecovery: baselineMaterializerRecoveryService, materializerCommand: baselineMaterializerCommandService, benchmark: baselineBenchmarkService, appendRuntimeEvent });

const iterationService = createIterationService(iterationPorts);
const runtimeProjectionService = createRuntimeProjectionService({ reconcileWorkflowState, projectState: (...args) => agentRuntime.projectState(...args) });

const autopilotService = createAutopilotService({
  ...(executionPackageStore?.inspectSource ? { canStartInitialGeneration: roundArtifactGuard.canStartInitialGeneration } : {}),
  contextService: autopilotContextService,
  fixedProfileService: autopilotFixedProfileService,
  strictSourceService: autopilotStrictSourceService,
  candidateBaselineService: autopilotCandidateBaselineService,
  candidateActionService: autopilotCandidateActionService,
  validationService: autopilotValidationService,
  iteration: iterationService,
  isFixedOperatorMission,
  isStrictZeroSourceMission,
  runtimeMode: () => agentRuntime.mode,
});
const runtimeAdvanceService = createRuntimeAdvanceService({ autopilot: autopilotService, advanceIteration, iteration: iterationService, reconcileWorkflowState, releaseResources: missionControlService.releaseResources, isResourceDeferred: testResourceGuard.isBusyError });

const reconcilePersistedBaselineFailure = (state) => projectBaselineFailure({ state, appendRuntimeEvent });
const recordStateMigration = (state, sourcePolicyMigration) => {
  const iterationPolicyMigrated = sourcePolicyMigration.recovery?.iterationPolicyChanged === true;
  appendRuntimeEvent(state, iterationPolicyMigrated ? 'mission.iteration_policy_migrated' : 'mission.source_policy_migrated', sourcePolicyMigration.recovery, { kind: 'migration', mode: 'client' });
  const materializerRecovered = sourcePolicyMigration.recovery?.previousBlocker === 'baseline_materializer_failed';
  const migrationTitle = iterationPolicyMigrated
    ? '固定 Profile 重试策略已升级'
    : materializerRecovered ? 'C550 Materializer 交付协议已升级' : 'C550 来源策略已升级';
  const migrationDetail = iterationPolicyMigrated
    ? `${sourcePolicyMigration.recovery?.previousBlocker ? `${sourcePolicyMigration.recovery.previousBlocker} 已解除，` : ''}候选生成上限调整为 ${sourcePolicyMigration.recovery.generationAttemptLimit}`
    : sourcePolicyMigration.recovery?.previousBlocker
      ? `${sourcePolicyMigration.recovery.previousBlocker} 已解除，${materializerRecovered ? 'Materializer' : 'Research'} 将自动重新执行`
      : 'Research 将按本地、联网、语义 fallback 顺序执行';
  addAuditEvent(state, migrationTitle, migrationDetail, 'blue', 'RefreshCw');
};
const runtimeMaintenanceService = createRuntimeMaintenanceService({ isManagedWorkspaceRuntimeMode, runKnowledgeMaintenance, runAutomaticAdoption: runAutomaticAdoptionWithSource, isMaximizeMission, refreshReferenceBenchmark, refreshReferenceAgent });
const pendingTestProgressService = createPendingTestProgressService({ missionState: missionProjectState,
  benchmarkProjection: benchmarkProjectionService, executeCommand, journal: commandJournal, registry: commandRegistry, persistState });
const runtimeStatePipelineService = createRuntimeStatePipelineService({
  maintenance: runtimeMaintenanceService,
  processTests: (options) => operatorTestQueue.dispatch(options),
  migrateState: (state) => migrateLocalC500TesterState(state, { enabled: localC500Config.enabled }),
  recordMigration: recordStateMigration,
  projectBaselineFailure: reconcilePersistedBaselineFailure,
  runtimeProjection: runtimeProjectionService,
  benchmarkProjection: benchmarkProjectionService,
  pendingTests: pendingTestProgressService,
  referencePreparation: referencePreparationService,
  repositoryAdoption: repositoryAdoptionService,
  runtimeAdvance: runtimeAdvanceService,
  canUseTestResources: testResourceGuard.available,
});

const runtimeLifecycleService = createRuntimeLifecycleService({
  readState: stateRepository.read,
  persistState,
  describeRuntime: () => retirementOnly ? readPersistedState().then(state => state.runtime) : agentRuntime.describe(),
  pipeline: observeRuntimePorts('pipeline', runtimeStatePipelineService, ['project', 'advance', 'advanceQueue']),
  missionScope: missionRuntimeScope,
  processIndependentTasks: async () => {
    if ((await operatorTestQueue.readTasks()).some(task => task.payload?.purpose === 'analysis'
      && (!['completed', 'failed', 'cancelled'].includes(task.status) || task.resourceRelease?.confirmed !== true))) {
      await operatorTestQueue.dispatch({ allowStart: true });
      return true;
    }
    return false;
  },
  canAdvance: () => runtimeOwnerPid <= 0 || processAlive(runtimeOwnerPid),
});
const loadRuntimeState = () => runtimeLifecycleService.read();
const advanceRuntimeState = (options) => runtimeLifecycleService.advance(options);
const runtimeAdvanceRoutes = createRuntimeAdvanceRoutes({ json, readJson, advanceRuntime: advanceRuntimeState });

async function handleApi(request, response, url) {
  if (Date.now() < agentConfigurationRestartUntil
    && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)
    && url.pathname !== '/api/agent-settings/apply-admission') {
    throw Object.assign(new Error('正在应用模型连接，请稍后重试。'), { code: 'AGENT_CONFIGURATION_APPLYING', status: 409 });
  }
  if (retirementOnly) {
    const approvedPath = '/api/missions/'+retirementOnly.expectedIdentity?.missionId+'/runs/'+retirementOnly.expectedIdentity?.runId+'/retire-execution';
    if (!((request.method === 'GET' && ['/api/health', '/api/state', '/api/operator-tests'].includes(url.pathname))
      || (request.method === 'POST' && url.pathname === approvedPath))) {
      json(response, 403, { code: 'RETIREMENT_MAINTENANCE_ONLY', error: 'This maintenance runtime accepts only reads and the exact approved retirement; workflow advancement is disabled.' });
      return;
    }
  }
  if (await systemRoutes({ request, response, url })) return;
  if (await agentSettingsRoutes({ request, response, url })) return;
  if (await executionSettingsRoutes({ request, response, url })) return;
  if (await agentConnectionsRoutes({ request, response, url })) return;
  if (remoteTargetRoutes && await remoteTargetRoutes({ request, response, url })) return;
  if (await filesystemRoutes({ request, response, url })) return;
  if (await projectRoutes({ request, response, url })) return;
  if (await missionRoutes({ request, response, url })) return;
  if (executionPackageRoutes && await executionPackageRoutes({ request, response, url })) return;
  if (await missionQueryRoutes({ request, response, url })) return;
  if (await iterationTraceRoutes({ request, response, url })) return;
  if (await semanticRoutes({ request, response, url })) return;
  if (await researchRoutes({ request, response, url })) return;
  if (await runRoutes({ request, response, url })) return;
  if (await reviewActionRoutes({ request, response, url })) return;
  if (await decisionRoutes({ request, response, url })) return;
  if (await candidateValidationRoutes({ request, response, url })) return;
  if (await missionContinuationRoutes({ request, response, url })) return;
  if (await baselineRoutes({ request, response, url })) return;
  if (await referencePreparationRoutes({ request, response, url })) return;
  if (await operatorTestRoutes({ request, response, url })) return;
  if (await missionControlRoutes({ request, response, url })) return;
  if (await knowledgeRoutes({ request, response, url })) return;
  if (await experienceRoutes({ request, response, url })) return;
  if (await runtimeQueryRoutes({ request, response, url })) return;
  if (await runtimeAdvanceRoutes({ request, response, url })) return;
  if (await runtimeStateRoutes({ request, response, url })) return;
  if (await resetRoutes({ request, response, url })) return;
  json(response, 404, { error: 'API endpoint not found.' });
}

await ensureStorage({ ensureWorkspace: !retirementOnly });
await mkdir(path.dirname(serverPidPath), { recursive: true });
const validateHttpRequest = createLocalHttpRequestValidator({ port, serveWeb, webPort: Number(process.env.WEB_PORT || 5173),
  runtimeInstance:`${bridge.pid}|${bridge.ownerPid}|${bridge.startedAt}` });
// Our mandatory Host check returns the same JSON error for HTTP/1.0 and 1.1,
// instead of Node's bodyless missing-Host response before the request handler.
const server = createServer({ requireHostHeader: false }, async (request, response) => {
  let url;
  try {
    url = validateHttpRequest(request);
    // Parse bounded request bodies before entering the mutation queue. Routes
    // consume the same cached readJson promise, never the socket a second time.
    if (url.pathname.startsWith('/api/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) await readJson(request);
    if ((url.pathname.startsWith('/api/') && ['GET', 'HEAD'].includes(request.method))
      || url.pathname.match(/^\/api\/missions\/[^/]+\/events\/stream$/)
      || (request.method === 'POST' && url.pathname === '/api/operator-tests/analysis/status')
      // Connection catalog I/O owns separate configuration storage; it must not
      // hold the Mission writer while waiting for a provider's network response.
      || url.pathname.startsWith('/api/agent-connections')
      || url.pathname.startsWith('/api/execution-settings')
      || url.pathname === '/api/health'
      || url.pathname === '/api/runtime') await handleApi(request, response, url);
    else if (url.pathname.startsWith('/api/')) await runRuntimeExclusive('http-mutation', () => handleApi(request, response, url));
    else await serveStatic(response, url);
  } catch (error) {
    console.error('[client-runtime]', error);
    const workflowError = serializeWorkflowError(normalizeWorkflowError(error, { phase: `api:${request.method} ${url?.pathname || '<invalid-request>'}`, source: 'client-runtime-api' }));
    json(response, error.status || 500, { error: workflowError.message, code: workflowError.code, workflowError, ...(error.details ? { details: error.details } : {}) });
  }
});

let autoTick = null;
server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    console.error(`[client-runtime] port ${port} is already in use; refusing duplicate runtime start (mode=${agentRuntime.mode || 'unknown'}, pid=${process.pid}).`);
    // A failed listener must not leave its auto-tick loop alive. This used to
    // keep a duplicate process spinning and competing for the same state file.
    if (autoTick) clearInterval(autoTick);
    process.exit(98);
    return;
  }
  console.error('[client-runtime] server error', error);
  process.exitCode = 1;
});

server.listen(port, '127.0.0.1', () => {
  // Only publish the PID after the listener is bound. A duplicate process
  // must never overwrite the live runtime's PID file before EADDRINUSE.
  writeFileSync(serverPidPath, `${process.pid}\n`, 'ascii');
  console.log(`[client-runtime] ${serveWeb ? 'web + local api' : 'local api'} listening on http://127.0.0.1:${port}`);
});

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  if (autoTick) clearInterval(autoTick);
  remoteExecution?.close();
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// A detached production runtime may only advance the workflow while its TUI
// owner is alive. Legacy/direct server launches without an owner retain their
// explicit OPERATOR_AUTO_TICK behavior for integration harnesses.
let autoTickBusy = false;
const configuredAutoTickIntervalMs = Number(process.env.OPERATOR_AUTO_TICK_INTERVAL_MS || 1500);
const autoTickIntervalMs = Number.isFinite(configuredAutoTickIntervalMs)
  ? Math.max(1000, configuredAutoTickIntervalMs)
  : 1500;
const runAutoTick = async () => {
  if (autoTickBusy) return;
  autoTickBusy = true;
  try {
    if (runtimeOwnerPid > 0 && !processAlive(runtimeOwnerPid)) {
      shutdown();
      return;
    }
    await runRuntimeExclusive('auto-tick', () => advanceRuntimeState());
  } catch (error) {
    console.error('[client-runtime:auto-tick]', error);
  } finally {
    autoTickBusy = false;
  }
};
autoTick = process.env.OPERATOR_AUTO_TICK !== '0'
  ? setInterval(() => { void runAutoTick(); }, autoTickIntervalMs)
  : null;
