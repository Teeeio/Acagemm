import { canonicalJson, contentDigest, validateExecutionManifest } from './execution-package-contract.mjs';
import { coverageIsComplete } from './correctness-coverage.mjs';

// Pure projection of adapter-owned original bytes. No filesystem, execution,
// HTTP flags, hardware admission or publication authority is provided here.
const same = (a, b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,159}$/u.test(value) && !value.includes('..');
const fail = () => { throw Object.assign(new Error('Original CPU execution evidence is missing or inconsistent.'), { code: 'CPU_EXECUTION_EVIDENCE_UNVERIFIED' }); };
const require = value => { if (!value) fail(); };
const canonicalEvidence = evidence => ({
  ...evidence, ...Object.fromEntries(['patchDigest', 'packageDigest', 'environmentDigest', 'acceptanceDigest']
    .map(key => [key, evidence[key].replace(/^sha256:/u, '')])),
});

export const deriveCpuExecutionProof = ({ task, originalTask, inputDigest, rawResult, config, claim, receipt,
  files, runnerDigest, expectedArgv } = {}) => {
  const payload = task?.payload, environment = rawResult?.environment;
  require(task && payload && originalTask && same(originalTask.payload, payload));
  require(originalTask.taskId === task.taskId && task.taskId && same(originalTask.candidate, task.candidate)
    && same(originalTask.matrix, task.matrix) && same(originalTask.hardware, task.hardware)
    && originalTask.operator === task.operator && originalTask.purpose === task.purpose
    && originalTask.deadlineAt === task.deadlineAt && originalTask.runPyDigest === task.runPyDigest);
  require(id(payload.missionId) && id(payload.requestId) && id(payload.candidate?.id) && digest(payload.candidate.digest)
    && task.purpose === 'candidate' && same(task.candidate, payload.candidate) && same(task.matrix, payload.matrix)
    && same(task.hardware, ['CPU']) && same(payload.matrix?.environments, ['CPU']) && same(payload.hardware, ['CPU']));
  require(claim && receipt && claim.ownerId === receipt.ownerId && claim.ownerId
    && same(task.executionClaim, claim) && same(claim.executionBoundary, receipt.executionBoundary)
    && receipt.resourceRelease?.confirmed === true && task.resourceRelease?.confirmed === true
    && same(task.resourceRelease, receipt.resourceRelease) && !receipt.cancelled && !task.cancelRequested
    && ['completed', 'failed'].includes(task.status));
  require(config && same(config.argv, expectedArgv) && config.cpuRunnerDigest === runnerDigest && digest(runnerDigest)
    && config.deadlineAt === task.deadlineAt);
  require(rawResult?.schemaVersion === 'operator-studio.cpu-result/v2' && rawResult.source === 'cpu-e2e'
    && rawResult.liveHardware === false && rawResult.publishable !== true && environment?.runtime === 'local-cpu-runner/v2'
    && environment.service === 'local-cpu-adapter' && environment.source === 'cpu-e2e' && environment.liveHardware === false
    && environment.hardware?.device === 'CPU' && typeof environment.hardware.python === 'string'
    && environment.candidateDigest === payload.candidate.digest && environment.taskContentDigest === inputDigest
    && digest(inputDigest) && environment.candidateRunPyDigest === files?.['run.py']?.digest
    && environment.oracleRunPyDigest === files?.['oracle.py']?.digest && task.runPyDigest === files?.['run.py']?.digest);
  const testSpec = payload.matrix?.testSpec, semantic = payload.semanticBinding;
  require(testSpec?.schemaVersion === 'operator-studio.test-spec/v1' && digest(semantic?.semanticDigest)
    && semantic.testSpecDigest === contentDigest(canonicalJson(testSpec))
    && semantic.oracleDigest === files['oracle.py'].digest);
  const expectedFiles = ['run.py', 'oracle.py', ...Object.keys(payload.implementationFiles || {})].sort();
  require(same(Object.keys(files).sort(), expectedFiles));
  const success = rawResult.status === 'completed' && task.status === 'completed' && receipt.exitCode === 0 && !rawResult.error;
  const failure = rawResult.status === 'failed' && task.status === 'failed' && receipt.exitCode === 1
    && rawResult.error?.role === 'candidate' && rawResult.error?.phase === 'correctness'
    && rawResult.correctness?.passed === false;
  require(success || failure);
  const correctness = rawResult.correctness;
  require(correctness && same(rawResult.correctness, task.result?.correctness ?? rawResult.correctness));
  if (success) {
    require(correctness.passed === true && correctness.total === payload.matrix.correctnessCases && coverageIsComplete(correctness));
    const profiles = testSpec.benchmark?.requiredProfiles, rows = rawResult.benchmark;
    require(Array.isArray(profiles) && profiles.length > 0 && Array.isArray(rows) && rows.length === profiles.length
      && profiles.every(profile => rows.filter(row => row.profile === profile).length === 1)
      && rows.every(row => row.environment === 'CPU' && row.unit === 'us' && Number.isFinite(row.value) && row.value > 0
        && row.samples === testSpec.benchmark.repeats && row.warmup === testSpec.benchmark.warmup
        && same(row.correctness, correctness) && row.measurementEvidence?.method === 'single-batch'
        && row.measurementEvidence.crossRunComparability === 'unknown'));
  } else require(Array.isArray(rawResult.benchmark) && rawResult.benchmark.length === 0);
  const environmentIdentity = {
    runtime: environment.runtime, service: environment.service, source: 'cpu-e2e', liveHardware: false,
    hardware: structuredClone(environment.hardware), runnerDigest,
  };
  const environmentDigest = contentDigest(canonicalJson(environmentIdentity));
  const layer = (role, names, extra = {}) => {
    const descriptors = names.map(name => ({ path: name, type: 'file', ...files[name] }));
    return { id: role, role, digest: contentDigest(canonicalJson({ files: descriptors, ...extra })), files: descriptors };
  };
  const candidateLayer = layer('candidate', ['run.py']);
  const dependencyLayer = layer('dependency', expectedFiles.filter(name => !['run.py', 'oracle.py'].includes(name)));
  const acceptanceLayer = layer('acceptance', ['oracle.py'], { testSpecDigest: semantic.testSpecDigest, semanticDigest: semantic.semanticDigest });
  const acceptance = { digest: acceptanceLayer.digest, testSpecDigest: semantic.testSpecDigest, semanticDigest: semantic.semanticDigest };
  const manifest = validateExecutionManifest({
    format: 'operator-execution-package/v1', schemaVersion: 1, language: 'python',
    adapter: { id: 'python-local-cpu', version: '2' }, target: { platform: 'local-cpu', device: 'cpu' },
    binding: { missionId: payload.missionId, workspaceId: payload.workspaceId || payload.missionId,
      candidateId: payload.candidate.id, candidateDigest: payload.candidate.digest },
    environment: { id: 'local-cpu', digest: environmentDigest },
    layers: [candidateLayer, dependencyLayer, acceptanceLayer],
    entrypoints: { candidate: 'run.py', acceptance: 'oracle.py' }, acceptance, build: {},
  });
  const packageDigest = contentDigest(canonicalJson(manifest));
  const evidence = canonicalEvidence({ missionId: payload.missionId, candidateId: payload.candidate.id, runId: payload.requestId,
    patchDigest: payload.candidate.digest, packageDigest, environmentDigest, acceptanceDigest: acceptance.digest,
    hardware: 'cpu', executionMode: 'cpu', outcome: success ? 'passed' : 'failed', operation: 'test', liveHardware: false });
  const result = { ...structuredClone(rawResult), publishable: false, semanticBinding: structuredClone(semantic), experienceEvidence: evidence };
  return { verified: true, evidence, result,
    summary: 'Original CPU task, source closure, independent oracle, specification, result and released process owner were revalidated; single-batch development evidence has unknown cross-run stability and causal effect.',
    scopeSource: { evidence: structuredClone(evidence), packageDigest, acceptance, testSpec: structuredClone(testSpec) },
  };
};

export const createCpuExperienceVerifier = ({ readTask, verifyRecordedCpuExecution } = {}) => {
  if (typeof readTask !== 'function' || typeof verifyRecordedCpuExecution !== 'function') throw new TypeError('CPU verification requires original queue and local execution readers.');
  return async ({ state, mission, observation, signal }) => {
    const unavailable = () => ({ verified: false, code: 'CPU_EXECUTION_EVIDENCE_UNVERIFIED' });
    if (signal?.aborted) throw signal.reason;
    const benchmark = state?.benchmark, evidence = observation?.evidence;
    if (state?.activeMissionId !== mission?.id || evidence?.missionId !== mission?.id || evidence.executionMode !== 'cpu'
      || evidence.hardware !== 'cpu' || evidence.liveHardware !== false || benchmark?.purpose !== 'candidate'
      || !['complete', 'failed'].includes(benchmark.status) || benchmark.resourceRelease?.confirmed !== true
      || !id(benchmark.testTaskId)) return unavailable();
    const queued = await readTask(benchmark.testTaskId);
    if (signal?.aborted) throw signal.reason;
    if (queued?.taskId !== benchmark.testTaskId || !id(queued.remoteTaskId)
      || !['completed', 'failed'].includes(queued.status) || queued.resourceRelease?.confirmed !== true
      || queued.payload?.missionId !== mission.id || queued.payload?.requestId !== evidence.runId
      || queued.payload?.candidate?.id !== evidence.candidateId || queued.payload?.candidate?.digest?.replace(/^sha256:/u, '') !== evidence.patchDigest
      || benchmark.runId !== evidence.runId || benchmark.candidate?.id !== evidence.candidateId
      || benchmark.candidate?.digest?.replace(/^sha256:/u, '') !== evidence.patchDigest) return unavailable();
    const proof = await verifyRecordedCpuExecution({ taskId: queued.remoteTaskId });
    if (signal?.aborted) throw signal.reason;
    if (proof?.verified !== true || !same(proof.evidence, evidence) || !same(queued.result, proof.result)
      || !same(benchmark.result, proof.result) || !same(queued.payload?.matrix, benchmark.matrix)
      || !same(queued.payload?.semanticBinding, benchmark.semanticBinding)
      || (benchmark.status === 'complete') !== (queued.status === 'completed')) return unavailable();
    return { verified: true, evidence: proof.evidence, summary: proof.summary, scopeSource: proof.scopeSource,
      resultSource: { taskId: queued.taskId, resultDigest: contentDigest(canonicalJson(proof.result)) } };
  };
};
