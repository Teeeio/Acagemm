import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExecutionPackageStore } from '../../client-runtime/execution-package-store.mjs';
import { contentDigest, canonicalJson } from '../../client-runtime/execution-package-contract.mjs';
import { METAX_C500_PACKAGE_ADAPTER as ID, METAX_C500_TARGET as TARGET, probeMetaxC500Runtime,
  createMetaxC500EnvironmentResolver } from '../../client-runtime/metax-c500/runtime.mjs';
import { createMetaxC500PackageAdapter } from '../../client-runtime/metax-c500/package-adapter.mjs';

import { resolvePythonExecutable } from '../../client-runtime/platform-runtime.mjs';

const project = fileURLToPath(new URL('../../', import.meta.url));
const parent = path.join(project, 'tools', 'metax-c500');
const cpuPython = process.env.OPERATOR_C500_TEST_PYTHON || resolvePythonExecutable({ rootDir: project });
const policy = { python: 'cpu-fixture-python', torch: 'cpu-fixture+metax', maca: 'cpu-fixture-maca', driver: 'cpu-fixture-driver' };
const observed = { vendor: 'metax', deviceName: 'MetaX C500', deviceIndex: 0, versions: policy,
  timer: { kind: 'maca-torch-event', validated: true }, pythonExecutable: cpuPython,
  mxSmiExecutable: '/cpu-fixture/mx-smi', compilerExecutable: null, testDouble: true,
  runnerDigest: contentDigest('original CPU fixture runner'), fixedEngineDigest: contentDigest('fixed CPU fixture engine') };
const probeResult = (rawMxSmi = 'CPU fixture only') => ({ status: 'ready', observed: { ...observed, rawMxSmi } });
const cpuProbe = async () => probeMetaxC500Runtime({ versionPolicy: policy, run: async () => ({ stdout: JSON.stringify(probeResult()) }) });
const parser = (command, args, options, callback) => execFile(cpuPython, args, options, callback);
const buildReceipt = input => ({
  preparationId: input.preparationId, packageDigest: input.packageDigest, environmentDigest: input.environmentDigest,
  resourceRelease: { confirmed: true, evidenceRef: 'cpu-contract-fixture:close-only-no-hardware-claim' },
  buildLoad: { status: 'passed', candidateLoaded: true, oracleLoaded: true, independentOracle: true,
    targetProbe: structuredClone(input.environment.observed), nativeBuild: { required: false, loadedExtension: false, artifacts: [] },
    candidateRunPyDigest: input.manifest.layers.find(l => l.role === 'candidate').files.find(f => f.path === input.manifest.entrypoints.candidate).digest,
    oracleDigest: input.manifest.layers.find(l => l.role === 'acceptance').files.find(f => f.path === input.manifest.entrypoints.acceptance).digest },
});
const withRoot = async work => {
  const root = await mkdtemp(path.join(parent, 'cpu-contract-'));
  try { return await work(root); }
  finally {
    const resolved = path.resolve(root);
    assert.ok(resolved.startsWith(path.resolve(parent) + path.sep));
    await rm(resolved, { recursive: true, force: true });
  }
};
const fixture = async (root, load = async input => buildReceipt(input), inspectPrepareLoad, options = {}) => {
  const environment = options.environment || (await cpuProbe()).environment;
  const adapter = createMetaxC500PackageAdapter({ rootDir: path.join(root, 'adapter'), execFileImpl: parser, prepareLoad: load, inspectPrepareLoad });
  const store = createExecutionPackageStore({ rootDir: path.join(root, 'store'), environments: { resolve: async () => environment }, adapters: { [ID.id]: adapter } });
  const spec = { schemaVersion: 'operator-studio.test-spec/v1', correctness: { requestedCases: 24 }, benchmark: { repeats: 7, requiredProfiles: ['large', 'small'], primaryProfile: 'large',
    ...(options.measurement ? { measurement: options.measurement } : {}) } };
  const assemble = (extra = {}) => store.assemble({ language: 'python', adapter: ID, environmentId: environment.id,
    binding: { missionId: 'cpu-mission', workspaceId: 'cpu-workspace', candidateId: 'cpu-candidate', candidateDigest: contentDigest('cpu-candidate') },
    candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': 'def run(x): return x\n' },
    acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': 'def run(x): return x\nreference = run\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n' },
      semanticDigest: contentDigest(canonicalJson(spec)), testSpec: spec },
    build: {}, ...extra });
  return { environment, adapter, store, assemble };
};

test('missing version pins start no probe; wrong vendor/device/timer are rejected', async () => {
  let starts = 0;
  await assert.rejects(probeMetaxC500Runtime({ run: async () => { starts++; } }), { code: 'METAX_C500_VERSION_POLICY_REQUIRED' });
  assert.equal(starts, 0);
  for (const change of [{ vendor: 'moore-threads' }, { deviceName: 'C550' }, { deviceName: 'C5000' }, { timer: { validated: false } }]) {
    await assert.rejects(probeMetaxC500Runtime({ versionPolicy: policy, run: async () => ({ stdout: JSON.stringify({ status: 'ready', observed: { ...observed, ...change } }) }) }),
      { code: 'METAX_C500_PROBE_INVALID' });
  }
});

test('locked environment excludes changing SMI utilization but binds versions', async () => {
  const query = raw => probeMetaxC500Runtime({ versionPolicy: policy, run: async () => ({ stdout: JSON.stringify(probeResult(raw)) }) });
  assert.equal((await query('load 0%')).environment.digest, (await query('load 90%')).environment.digest);
  await assert.rejects(probeMetaxC500Runtime({ versionPolicy: { ...policy, maca: 'changed' }, run: async () => ({ stdout: JSON.stringify(probeResult()) }) }), { code: 'METAX_C500_VERSION_MISMATCH' });
});

const nativeMeasurement = { schemaVersion: 'operator-studio.benchmark-measurement/v1',
  timeScope: 'kernel-duration-sum-per-invocation', statistic: 'arithmetic-mean', unit: 'us', backend: 'mcpti' };
const nativeProbe = (change = {}, selection = 'mcpti-kernel-mean-v1') => probeMetaxC500Runtime({ versionPolicy: policy,
  environment: { OPERATOR_METAX_C500_TIMER: selection }, run: async () => ({ stdout: JSON.stringify({ status: 'ready',
    observed: { ...observed, timer: { kind: 'maca-mcpti-kernel-mean-v1', validated: true, reportedUnit: 'us',
      repeatsUnit: 'count', warmupUnit: 'count', statistic: 'arithmetic-mean', timeScope: 'kernel-duration-sum-per-invocation' },
    mcptiLibraryDigest: contentDigest('CPU fixture native library'), ...change } }) }) });

test('native timer selection binds the exact descriptor and observed library identity', async () => {
  const native = await nativeProbe();
  assert.notEqual(native.environment.digest, (await cpuProbe()).environment.digest);
  assert.notEqual(native.environment.digest, (await nativeProbe({ mcptiLibraryDigest: contentDigest('changed CPU fixture library') })).environment.digest);
  await assert.rejects(nativeProbe({}, ''), { code: 'METAX_C500_PROBE_INVALID' });
  await assert.rejects(nativeProbe({}, 'unknown'), { code: 'METAX_C500_TIMER_INVALID' });
  await assert.rejects(nativeProbe({ timer: { ...native.environment.observed.timer, statistic: 'median' } }), { code: 'METAX_C500_PROBE_INVALID' });
});

test('immutable preparation admits native mean only with its frozen measurement contract', () => withRoot(async root => {
  const { environment } = await nativeProbe();
  const { adapter, store, assemble } = await fixture(root, undefined, undefined, { environment, measurement: nativeMeasurement });
  const pkg = await assemble(), prepared = await store.prepare(pkg.packageDigest);
  assert.equal((await adapter.verifyPreparedArtifact({ manifest: pkg.manifest, environment,
    preparedArtifactDigest: prepared.preparedArtifactDigest })).valid, true);
}));

test('mixed Event/native preparation contracts start no build/load work', async () => {
  for (const native of [false, true]) await withRoot(async root => {
    let starts = 0;
    const { environment } = native ? await nativeProbe() : await cpuProbe();
    const { store, assemble } = await fixture(root, async input => { starts++; return buildReceipt(input); }, undefined,
      { environment, ...(native ? {} : { measurement: nativeMeasurement }) });
    const pkg = await assemble();
    await assert.rejects(store.prepare(pkg.packageDigest), { code: 'METAX_C500_TIMER_CONTRACT_MISMATCH' });
    assert.equal(starts, 0);
  });
});

test('resolver does not substitute NVIDIA/MUSA and failed refresh cannot use old cache', async () => {
  let starts = 0;
  const resolver = createMetaxC500EnvironmentResolver({ probe: async () => { starts++; if (starts === 2) throw Error('CPU refresh fixture fault'); return cpuProbe(); } });
  await assert.rejects(resolver.resolve('musa-mtt'), { code: 'PACKAGE_ENVIRONMENT_UNKNOWN' });
  assert.equal(starts, 0);
  const initial = await resolver.resolve('metax-c500');
  assert.deepEqual(initial.target, TARGET);
  await assert.rejects(resolver.resolve('metax-c500', { refresh: true }), /fixture fault/);
  await resolver.resolve('metax-c500');
  assert.equal(starts, 3);
});

test('actual immutable store admits only bound build/load and rechecks staged bytes', () => withRoot(async root => {
  const { adapter, store, assemble, environment } = await fixture(root);
  const pkg = await assemble();
  const prepared = await store.prepare(pkg.packageDigest);
  const artifact = await adapter.verifyPreparedArtifact({ manifest: pkg.manifest, environment, preparedArtifactDigest: prepared.preparedArtifactDigest });
  assert.equal(artifact.valid, true);
  const admission = await store.verifyAdmission({ requestId: 'cpu-request', missionId: 'cpu-mission', workspaceId: 'cpu-workspace',
    packageDigest: pkg.packageDigest, candidate: { id: 'cpu-candidate', digest: contentDigest('cpu-candidate') },
    environmentDigest: environment.digest, acceptanceDigest: pkg.manifest.acceptance.digest, target: TARGET, build: {}, adapter: ID,
    admissionId: prepared.admissionId, purpose: 'candidate', checks: ['correctness', 'benchmark'],
    deadline: new Date(Date.now()+60000).toISOString(), limits: { timeoutSeconds: 10 } });
  assert.equal(admission.admission.preparedArtifactDigest, prepared.preparedArtifactDigest);
  await writeFile(path.join(artifact.root, 'oracle.py'), 'changed oracle', 'utf8');
  assert.equal((await adapter.verifyPreparedArtifact({ manifest: pkg.manifest, environment, preparedArtifactDigest: prepared.preparedArtifactDigest })).valid, false);
}));

test('no supervised prepare port is an explicit failure before source execution', () => withRoot(async root => {
  const { store, assemble } = await fixture(root, null);
  const pkg = await assemble();
  await assert.rejects(store.prepare(pkg.packageDigest), { code: 'METAX_C500_PREPARATION_PORT_REQUIRED' });
}));

test('released candidate preparation keeps original advisory identity across retries and recovery; no admission', () => withRoot(async root => {
  let starts = 0;
  const { store, assemble } = await fixture(root, async input => {
    starts++;
    return { ...buildReceipt(input), resourceRelease: { confirmed: true, evidenceRef: 'cpu-original-exit', receiptDigest: contentDigest('original exit') },
      buildLoad: { status: 'failed', supervisorExitCode: 1, error: { code: 'METAX_C500_CANDIDATE_PREPARATION_FAILED',
        phase: 'build', role: 'candidate', message: 'CPU fixture unannotated global' } } };
  });
  const pkg = await assemble();
  let original;
  await assert.rejects(store.prepare(pkg.packageDigest), error => {
    original = error.preparationDiagnostic;
    assert.equal(error.code, 'METAX_C500_BUILD_LOAD_FAILED');
    assert.equal(original.advisoryOnly, true);
    assert.deepEqual(original.binding, pkg.manifest.binding);
    assert.deepEqual(original.acceptance, pkg.manifest.acceptance);
    assert.equal(original.candidateSourceDigest, pkg.manifest.layers.find(l => l.role === 'candidate').files[0].digest);
    assert.equal(original.oracleDigest, pkg.manifest.layers.find(l => l.role === 'acceptance').files[0].digest);
    return true;
  });
  const record = await store.reconcilePreparation(pkg.packageDigest);
  assert.equal(record.status, 'rejected');
  assert.equal(record.admissionId, undefined);
  assert.deepEqual(record.preparationDiagnostic, original);
  // Simulate loss of the store outcome after the adapter's durable failed claim.
  const recordFile = path.join(root, 'store', 'preparations', pkg.packageDigest.slice(7) + '.json');
  await writeFile(recordFile, canonicalJson({ status: 'preparing', packageDigest: pkg.packageDigest,
    preparationId: original.preparationId, startedAt: record.startedAt, deadline: record.deadline }));
  const recovered = await store.reconcilePreparation(pkg.packageDigest);
  assert.deepEqual(recovered.preparationDiagnostic, original);
  await assert.rejects(store.prepare(pkg.packageDigest), error => {
    assert.deepEqual(error.preparationDiagnostic, original); return true;
  });
  assert.equal(starts, 1, 'original rejection is terminal for identical package bytes');
}));

test('oracle, backend, foreign, unconfirmed and proofless errors cannot supply candidate repair diagnostics', async () => {
  for (const kind of ['oracle', 'backend', 'foreign', 'unreleased', 'proofless']) await withRoot(async root => {
    const { store, assemble } = await fixture(root, async input => ({ ...buildReceipt(input),
      ...(kind === 'foreign' ? { preparationId: 'other' } : {}),
      resourceRelease: { confirmed: kind !== 'unreleased', evidenceRef: 'cpu-exit',
        ...(kind === 'proofless' ? {} : { receiptDigest: contentDigest('exit') }) },
      buildLoad: { status: 'failed', supervisorExitCode: 1, error: { code: 'METAX_C500_CANDIDATE_PREPARATION_FAILED',
        phase: 'build', role: ['oracle', 'backend'].includes(kind) ? kind : 'candidate', message: 'CPU fault' } } }));
    const pkg = await assemble();
    await assert.rejects(store.prepare(pkg.packageDigest), error => { assert.equal(error.preparationDiagnostic, undefined); return true; });
  });
});

test('released-reference artifact verification permits only a separately bound runner change and never rebuilds', () => withRoot(async root => {
  let builds = 0;
  const { adapter, store, assemble, environment } = await fixture(root, async input => { builds += 1; return buildReceipt(input); });
  const pkg = await assemble(), prepared = await store.prepare(pkg.packageDigest);
  const changed = structuredClone(environment); changed.observed.runnerDigest = contentDigest('new diagnostic CPU fixture runner');
  const redigest = value => { value.digest = contentDigest(canonicalJson({ observed: value.observed, versionPolicy: value.versionPolicy,
    target: value.target, isolation: value.isolation, policy: value.policy })); return value; };
  redigest(changed);
  assert.notEqual(changed.digest, environment.digest);
  assert.equal((await adapter.verifyPreparedArtifact({ manifest: pkg.manifest, environment: changed,
    preparedArtifactDigest: prepared.preparedArtifactDigest })).valid, false, 'ordinary preparation cannot borrow the changed environment');
  const input = { manifest: pkg.manifest, sourceEnvironment: environment, diagnosticEnvironment: changed,
    preparedArtifactDigest: prepared.preparedArtifactDigest };
  const result = await adapter.verifyReferenceAnalysisArtifact(input);
  assert.equal(result.valid, true); assert.equal(result.sourceEnvironmentDigest, environment.digest);
  assert.equal(result.diagnosticEnvironmentDigest, changed.digest);
  assert.deepEqual(result.runnerDigests, { source: environment.observed.runnerDigest, current: changed.observed.runnerDigest });
  assert.equal(builds, 1);
  const historicalPayload = { requestId: 'old-reference', missionId: pkg.manifest.binding.missionId,
    workspaceId: pkg.manifest.binding.workspaceId, candidate: { id: pkg.manifest.binding.candidateId, digest: pkg.manifest.binding.candidateDigest },
    packageDigest: pkg.packageDigest, admissionId: prepared.admissionId, preparedArtifactDigest: prepared.preparedArtifactDigest,
    environmentDigest: environment.digest, acceptanceDigest: pkg.manifest.acceptance.digest, target: TARGET, build: {}, adapter: ID,
    purpose: 'baseline', checks: ['correctness', 'benchmark'], deadline: new Date(Date.parse(prepared.issuedAt) + 600000).toISOString(),
    limits: { timeoutSeconds: 60 }, matrix: { testSpec: (await store.inspectSource(pkg.packageDigest)).testSpec } };
  const executionPackage = Object.fromEntries(['packageDigest','admissionId','preparedArtifactDigest','environmentDigest','acceptanceDigest',
    'workspaceId','target','build','adapter'].map(key => [key, historicalPayload[key]]));
  const sourceTask = { taskId: 'queue_original', remoteTaskId: 'backend_original', payload: historicalPayload, status: 'completed',
    executionStartedAt: new Date(Date.parse(prepared.issuedAt) + 10).toISOString(), completedAt: new Date(Date.parse(prepared.issuedAt) + 20).toISOString(),
    resourceRelease: { confirmed: true }, result: { status: 'completed', publishable: false, executionPackage,
      environment: { liveHardware: true, executionPackage, targetProbe: environment.observed },
      correctness: { passed: true, coverage: { complete: true } }, benchmark: [{ usable: false }],
      oracleDigest: result.buildLoad.oracleDigest, measurementBinding: { candidateSourceDigest: result.buildLoad.candidateRunPyDigest,
        oracleDigest: result.buildLoad.oracleDigest, binding: { candidateDigest: historicalPayload.candidate.digest,
          runId: historicalPayload.requestId, taskId: 'backend_original', semanticDigest: pkg.manifest.acceptance.semanticDigest, sourceRunId: null } } } };
  const nowMs = Date.parse(prepared.expiresAt) + 1000;
  const analysis = { ...historicalPayload, requestId: 'analysis_' + contentDigest(canonicalJson({ mode: 'released-reference/v1', sourceTaskId: sourceTask.taskId })).slice(7),
    mode: 'released-reference/v1', purpose: 'analysis', analysisOnly: true, checks: ['diagnostics'],
    analysisSource: { queueTaskId: sourceTask.taskId, backendTaskId: sourceTask.remoteTaskId, sourcePurpose: 'baseline',
      sourceResultDigest: contentDigest(canonicalJson(sourceTask.result)), candidateSourceDigest: result.buildLoad.candidateRunPyDigest },
    deadline: new Date(nowMs + 180000).toISOString(), limits: { timeoutSeconds: 180 } };
  const diagnosticStore = createExecutionPackageStore({ rootDir: path.join(root, 'store'), now: () => new Date(nowMs),
    environments: { resolve: async () => changed }, adapters: { [ID.id]: adapter } });
  const minted = await diagnosticStore.prepareReferenceAnalysis({ request: analysis, sourceTask });
  const dispatched = await diagnosticStore.verifyAdmission({ ...analysis, admissionId: minted.admissionId,
    preparedArtifactDigest: minted.preparedArtifactDigest, deadline: minted.deadline, limits: { timeoutSeconds: minted.timeoutSeconds } });
  assert.deepEqual(dispatched.environment, environment, 'original artifact environment is not relabelled');
  assert.deepEqual(dispatched.diagnosticEnvironment, changed, 'actual observer gets a distinct identity');
  assert.deepEqual(dispatched.admission.analysisScope.runnerDigests, result.runnerDigests);
  assert.equal(builds, 1, 'store admission and dispatch do not repeat preparation');
  for (const modify of [value => { value.observed.fixedEngineDigest = contentDigest('other engine'); },
    value => { value.observed.pythonExecutable = '/another/python'; }, value => { value.observed.deviceIndex = 1; },
    value => { value.observed.versions.torch = 'other'; }, value => { value.policy.publishable = true; }]) {
    const drift = structuredClone(changed); modify(drift); redigest(drift);
    await assert.rejects(() => adapter.verifyReferenceAnalysisArtifact({ ...input, diagnosticEnvironment: drift }), { code: 'PACKAGE_ENVIRONMENT_CHANGED' });
  }
  const forgedSource = structuredClone(environment); forgedSource.observed.runnerDigest = changed.observed.runnerDigest; redigest(forgedSource);
  await assert.rejects(() => adapter.verifyReferenceAnalysisArtifact({ ...input, sourceEnvironment: forgedSource }), { code: 'PACKAGE_ENVIRONMENT_CHANGED' });
  await writeFile(path.join(result.root, 'oracle.py'), 'changed oracle', 'utf8');
  assert.equal((await adapter.verifyReferenceAnalysisArtifact(input)).valid, false);
  assert.equal(builds, 1, 'no additional build/load occurs in either success or refusal');
}));

test('missing release or foreign receipts remain quarantined, not released', async () => {
  for (const mode of ['missing-release', 'foreign', 'throw']) await withRoot(async root => {
    const { adapter, store, assemble } = await fixture(root, async input => {
      if (mode === 'throw') throw Error('unknown worker fixture fault');
      const result = buildReceipt(input);
      if (mode === 'foreign') result.preparationId = 'another-preparation';
      if (mode === 'missing-release') result.resourceRelease = { confirmed: false };
      return result;
    });
    const pkg = await assemble();
    await assert.rejects(store.prepare(pkg.packageDigest));
    const claim = JSON.parse(await readFile(path.join(root, 'store/preparations', pkg.packageDigest.slice(7)+'.json'), 'utf8'));
    const inspected = await adapter.inspectPreparation({ preparationId: claim.preparationId, packageDigest: pkg.packageDigest, environmentDigest: pkg.manifest.environment.digest });
    assert.equal(inspected.resourceRelease.confirmed, false);
  });
});

test('changed loaded oracle and native fallback never produce admission', async () => {
  for (const mode of ['oracle', 'native']) await withRoot(async root => {
    const { store, assemble, environment } = await fixture(root, async input => {
      const result = buildReceipt(input);
      if (mode === 'oracle') result.buildLoad.oracleDigest = contentDigest('foreign oracle');
      return result;
    });
    if (mode === 'native') {
      environment.versionPolicy.compiler = 'cpu-compiler-pin';
      environment.observed.compilerExecutable = '/fixture/compiler';
      environment.observed.versions.compiler = 'cpu-compiler-pin';
    }
    const pkg = await assemble(mode === 'native' ? { candidateFiles: { 'run.py': 'def run(x): return x\n', 'operator.cu': 'CPU fixture only' } } : {});
    await assert.rejects(store.prepare(pkg.packageDigest), { code: mode === 'oracle' ? 'METAX_C500_PREPARATION_BINDING_MISMATCH' : 'METAX_C500_NATIVE_BUILD_MISSING' });
  });
});


test('direct C500 probe uses shared bounded policy and isolated Python without renewing deadline', async () => {
  let captured;
  const run = async (command, args, options) => { captured = { args, options }; return { stdout: JSON.stringify(probeResult()) }; };
  await probeMetaxC500Runtime({ versionPolicy: policy, environment: { OPERATOR_ACCELERATOR_PROBE_TIMEOUT_MS: '90000' }, run });
  assert.equal(captured.options.timeout, 90000); assert.deepEqual(captured.args.slice(0, 2), ['-I', '-B']);
  await probeMetaxC500Runtime({ versionPolicy: policy, timeoutMs: 90000, deadline: new Date(Date.now() + 2000).toISOString(), run });
  assert.ok(captured.options.timeout > 0 && captured.options.timeout <= 2000);
  await assert.rejects(() => probeMetaxC500Runtime({ versionPolicy: policy, timeoutMs: 120001, run }), { code: 'ACCELERATOR_PROBE_LIMIT_INVALID' });
});


test('materializer success cannot release an unknown C500 build; original supervisor inspection can only release it', () => withRoot(async root => {
  let original, inspectedInput;
  const { adapter, store, assemble } = await fixture(root, async input => {
    original = input;
    throw Error('CPU fixture lost build result');
  }, async input => {
    inspectedInput = input;
    return { ...input, status: 'cancelled', resourceRelease: { confirmed: true,
      evidenceRef: 'cpu-fixture:original-supervisor-exit', receiptDigest: contentDigest('original supervisor receipt') },
      buildLoad: buildReceipt(original).buildLoad };
  });
  const pkg = await assemble();
  await assert.rejects(store.prepare(pkg.packageDigest), /lost build result/);
  const claimFile = path.join(root, 'adapter/c500-preparations', original.preparationId + '.json');
  const claimBytes = await readFile(claimFile, 'utf8');
  assert.equal(JSON.parse(claimBytes).environmentDigest, pkg.manifest.environment.digest);
  const materialized = JSON.parse(await readFile(path.join(root, 'adapter/materialized/preparations', original.preparationId + '.json'), 'utf8'));
  assert.equal(materialized.status, 'completed');
  const binding = { preparationId: original.preparationId, packageDigest: pkg.packageDigest, environmentDigest: pkg.manifest.environment.digest };
  const withoutInspector = createMetaxC500PackageAdapter({ rootDir: path.join(root, 'adapter') });
  assert.equal((await withoutInspector.inspectPreparation(binding)).resourceRelease.confirmed, false);
  const result = await adapter.inspectPreparation(binding);
  assert.deepEqual(inspectedInput, binding);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.resourceRelease.confirmed, true);
  assert.equal(result.resourceRelease.receiptDigest, contentDigest('original supervisor receipt'));
  assert.equal(result.buildLoad, undefined);
  assert.equal(result.preparedArtifactDigest, undefined);
  assert.equal(await readFile(claimFile, 'utf8'), claimBytes);
  const storeRecord = JSON.parse(await readFile(path.join(root, 'store/preparations', pkg.packageDigest.slice(7) + '.json'), 'utf8'));
  assert.equal(storeRecord.status, 'quarantined');
  assert.equal(storeRecord.admissionId, undefined);
}));

test('recovery refuses foreign, nonterminal, missing and failed supervisor evidence; legacy binding uses the original manifest', () => withRoot(async root => {
  let original, returned, calls = 0;
  const { adapter, store, assemble } = await fixture(root, async input => { original = input; throw Error('CPU unknown build'); },
    async () => { calls++; if (returned instanceof Error) throw returned; return returned; });
  const pkg = await assemble();
  await assert.rejects(store.prepare(pkg.packageDigest));
  const binding = { preparationId: original.preparationId, packageDigest: pkg.packageDigest, environmentDigest: pkg.manifest.environment.digest };
  const good = { ...binding, status: 'completed', resourceRelease: { confirmed: true, evidenceRef: 'cpu-fixture:original-exit' } };
  for (const wrong of [
    { ...good, preparationId: 'foreign-preparation' },
    { ...good, packageDigest: contentDigest('foreign package') },
    { ...good, environmentDigest: contentDigest('foreign environment') },
    { ...good, status: 'ready' }, { ...good, status: 'preparing' },
    { ...good, resourceRelease: { confirmed: false, evidenceRef: 'cpu-fixture:original-exit' } },
    { ...good, resourceRelease: { confirmed: true } },
    { ...good, resourceRelease: { confirmed: true, evidenceRef: ' ' } },
    null, Error('CPU inspect unavailable'),
  ]) {
    returned = wrong;
    const result = await adapter.inspectPreparation(binding);
    assert.equal(result.status, 'unknown');
    assert.equal(result.resourceRelease.confirmed, false);
  }
  returned = good;
  const before = calls;
  assert.equal((await adapter.inspectPreparation({ ...binding, packageDigest: contentDigest('foreign package') })).resourceRelease.confirmed, false);
  assert.equal((await adapter.inspectPreparation({ ...binding, environmentDigest: contentDigest('foreign environment') })).resourceRelease.confirmed, false);
  assert.equal(calls, before);
  const claimFile = path.join(root, 'adapter/c500-preparations', binding.preparationId + '.json');
  const legacy = JSON.parse(await readFile(claimFile, 'utf8'));
  delete legacy.environmentDigest;
  legacy.status = 'preparing';
  await writeFile(claimFile, JSON.stringify(legacy));
  assert.equal((await adapter.inspectPreparation(binding)).resourceRelease.confirmed, true);
  assert.equal((await adapter.inspectPreparation({ preparationId: binding.preparationId, packageDigest: binding.packageDigest })).resourceRelease.confirmed, false);
  const missing = { ...binding, preparationId: 'never-started' };
  assert.equal((await adapter.inspectPreparation(missing)).status, 'not_started');
  assert.equal((await adapter.inspectPreparation({ ...missing, packageDigest: 'invalid' })).resourceRelease.confirmed, false);
}));

test('late successful build/load with original release evidence never creates C500 admission', () => withRoot(async root => {
  const controller = new AbortController();
  const { adapter, store, assemble, environment } = await fixture(root, async input => {
    controller.abort();
    return buildReceipt(input);
  });
  const pkg = await assemble();
  const { testSpec } = await store.validate(pkg.packageDigest);
  const binding = { preparationId: 'cpu-late-build', packageDigest: pkg.packageDigest, environmentDigest: environment.digest };
  await assert.rejects(adapter.prepare({ ...binding, manifest: pkg.manifest, environment, testSpec,
    readBlob: store.readBlob, signal: controller.signal, deadline: new Date(Date.now() + 60000).toISOString() }),
    error => error.code === 'PACKAGE_PREPARATION_TIMEOUT' && error.resourceRelease.confirmed === true);
  const result = await adapter.inspectPreparation(binding);
  assert.equal(result.status, 'failed');
  assert.equal(result.resourceRelease.confirmed, true);
  const claim = JSON.parse(await readFile(path.join(root, 'adapter/c500-preparations/cpu-late-build.json'), 'utf8'));
  assert.equal(claim.preparedArtifactDigest, undefined);
  await assert.rejects(readFile(path.join(root, 'adapter/c500-artifacts')), { code: 'ENOENT' });
}));
