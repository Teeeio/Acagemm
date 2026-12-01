import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir, symlink, unlink, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createExecutionPackageStore, contentDigest } from '../client-runtime/execution-package-store.mjs';
import { canonicalJson } from '../client-runtime/execution-package-contract.mjs';
import { createOperatorTestTool } from '../client-runtime/operator-test-tool.mjs';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
const root = await mkdtemp(path.join(os.tmpdir(), 'execution-package-'));
const h = contentDigest('test');
const target = { platform: 'test-x64', device: 'cpu' };
const adapterDescriptor = { id: 'test-language-cpu', version: '1' };
let environment = { digest: h, target, isolation: { kind: 'container', enforced: true } };
let prepareCount = 0;
let pendingRelease;
const adapter = {
  version: '1', languages: ['test-language'], verifyPreparedArtifact: async () => ({ valid: true }),
  prepare: async ({ packageDigest, environment: actual }) => { prepareCount += 1; return { status: 'ready', packageDigest, environmentDigest: actual.digest, preparedArtifactDigest: h, resourceRelease: { confirmed: true } }; },
};
const environmentPort = { resolve: async () => environment };
const makeStore = (dir = root, selected = adapter, options = {}) => createExecutionPackageStore({ rootDir: dir, environments: environmentPort, adapters: { [adapterDescriptor.id]: selected }, ...options });
const input = {
  language: 'test-language', adapter: adapterDescriptor,
  binding: { missionId: 'm1', workspaceId: 'w1', candidateId: 'c1', candidateDigest: h },
  environmentId: 'locked-test-runtime', candidateEntrypoint: 'src/operator.code',
  candidateFiles: { 'src/operator.code': 'candidate', 'src/data.bin': { encoding: 'base64', content: 'AAEC' } },
  dependencyFiles: { 'deps/library.code': 'offline-dependency' },
  acceptance: { entrypoint: 'suite/oracle.code', files: { 'suite/oracle.code': 'independent-oracle' }, testSpec: { cases: ['minimal', 'boundary'] }, semanticDigest: h },
};
let checks = 0;
const rejects = async (operation, code) => { await assert.rejects(operation, (error) => error.code === code); checks += 1; };
try {
  for (const admissionTtlMs of [0, -1, Infinity, NaN, 1.5, 86400001]) {
    assert.throws(() => createExecutionPackageStore({ rootDir: root, environments: environmentPort, adapters: {}, admissionTtlMs }), TypeError); checks += 1;
  }
  const store = makeStore();
  const pkg = await store.assemble(input);
  const repeated = await store.assemble({ ...input, candidateFiles: { 'src/data.bin': input.candidateFiles['src/data.bin'], 'src/operator.code': 'candidate' } });
  assert.equal(pkg.packageDigest, repeated.packageDigest); checks += 1;
  const assemblyDeadline = new Date(Date.now() + 1000).toISOString();
  const assemblyOptions = [];
  const assemblyStore = createExecutionPackageStore({ rootDir: path.join(root, 'bounded-assembly'), inspectionTimeoutMs: 30000,
    environments: { resolve: async (_id, options) => { assemblyOptions.push(options); return environment; },
      readPreparationEnvironment: async (_id, options) => { assemblyOptions.push(options); return null; },
      capturePreparationObservationContext: () => null, acceptPreparedObservation: async () => false },
    adapters: { [adapterDescriptor.id]: { ...adapter, preparationEnvironmentObservationVersion: 1 } } });
  const boundedAssembly = await assemblyStore.assemble(input, { deadline: assemblyDeadline });
  assert.equal(boundedAssembly.packageDigest, pkg.packageDigest, 'execution deadlines do not enter immutable package identity'); checks += 1;
  assert.equal(assemblyOptions.length, 2);
  for (const options of assemblyOptions) assert.ok(Date.parse(options.deadline) <= Date.parse(assemblyDeadline), 'both existing environment ports retain the original absolute assembly deadline'); checks += 1;
  await rejects(() => assemblyStore.assemble(input, { deadline: new Date(Date.now() - 1).toISOString() }), 'PACKAGE_INSPECTION_TIMEOUT');
  assert.equal(assemblyOptions.length, 2, 'expired assembly cannot start another environment inspection'); checks += 1;
  const noDeviceStore = createExecutionPackageStore({ rootDir: root,
    environments: { resolve: async () => { throw Error('Source inspection must not probe a device'); } },
    adapters: { [adapterDescriptor.id]: adapter } });
  const inspected = await noDeviceStore.inspectSource(pkg.packageDigest);
  assert.deepEqual(inspected.manifest, pkg.manifest); checks += 1;
  assert.deepEqual(inspected.testSpec, input.acceptance.testSpec); checks += 1;
  await assert.rejects(() => noDeviceStore.validate(pkg.packageDigest), /must not probe/); checks += 1;
  const admitted = await store.prepare(pkg.packageDigest);
  assert.deepEqual(admitted.environmentSnapshot, environment, 'new admission includes the complete trusted environment'); checks += 1;
  const storedAdmission = JSON.parse(await readFile(path.join(root, 'admissions', admitted.admissionId.slice(7) + '.json')));
  assert.deepEqual(storedAdmission.environmentSnapshot, environment); checks += 1;
  const request = {
    requestId: 'r1', purpose: 'candidate', missionId: 'm1', workspaceId: 'w1', candidate: { id: 'c1', digest: h },
    packageDigest: pkg.packageDigest, admissionId: admitted.admissionId,
    environmentDigest: h, acceptanceDigest: pkg.manifest.acceptance.digest, target,
    deadline: new Date(Date.now() + 60000).toISOString(), checks: ['correctness', 'benchmark'], limits: { timeoutSeconds: 10 },
  };
  assert.equal((await store.verifyAdmission(request)).manifest.language, 'test-language'); checks += 1;
  await rejects(() => store.verifyAdmission({ ...request, admissionId: contentDigest('forged') }), 'PACKAGE_NOT_ADMITTED');
  environment = { ...environment, digest: contentDigest('environment changed') };
  await rejects(() => store.verifyAdmission(request), 'PACKAGE_ENVIRONMENT_CHANGED');
  environment = { ...environment, digest: h, isolation: { kind: 'plain-python', enforced: false } };
  await rejects(() => store.prepare(pkg.packageDigest), 'EXECUTION_ISOLATION_UNAVAILABLE');
  environment = { ...environment, isolation: { kind: 'plain-python', enforced: true } };
  await rejects(() => store.verifyAdmission(request), 'EXECUTION_ISOLATION_UNAVAILABLE');
  environment = { ...environment, isolation: { kind: 'container', enforced: true } };
  const different = await store.assemble({ ...input, candidateFiles: { ...input.candidateFiles, 'src/operator.code': 'modified' } });
  await rejects(() => store.verifyAdmission({ ...request, packageDigest: different.packageDigest }), 'PACKAGE_ADMISSION_CONFLICT');

  // The MVP shared-GPU policy is a separate, explicit trusted environment. It
  // does not make the ordinary host-Python or CPU path admissible.
  const gpuTarget = { platform: 'test-x64', device: 'gpu' };
  const gpuEnvironment = {
    digest: contentDigest('shared gpu environment'), target: gpuTarget,
    isolation: { kind: 'shared-host-gpu', enforced: false },
    policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' },
  };
  const gpuStore = createExecutionPackageStore({
    rootDir: path.join(root, 'shared-gpu'),
    environments: { resolve: async () => gpuEnvironment },
    adapters: { [adapterDescriptor.id]: adapter },
  });
  const gpuPackage = await gpuStore.assemble({ ...input, environmentId: 'shared-gpu', target: gpuTarget });
  const gpuAdmission = await gpuStore.prepare(gpuPackage.packageDigest);
  const gpuRequest = {
    ...request, requestId: 'gpu-r1', packageDigest: gpuPackage.packageDigest,
    admissionId: gpuAdmission.admissionId, environmentDigest: gpuEnvironment.digest,
    target: gpuTarget, deadline: new Date(Date.now() + 60000).toISOString(),
  };
  assert.equal((await gpuStore.verifyAdmission(gpuRequest)).environment.policy.allowSharedHostGpu, true); checks += 1;
  const gpuRejected = { ...gpuEnvironment, policy: { allowSharedHostGpu: false, packageBoundary: 'adapter-enforced' } };
  const rejectedGpuStore = createExecutionPackageStore({
    rootDir: path.join(root, 'shared-gpu-rejected'),
    environments: { resolve: async () => gpuRejected },
    adapters: { [adapterDescriptor.id]: adapter },
  });
  const rejectedGpuPackage = await rejectedGpuStore.assemble({ ...input, environmentId: 'shared-gpu-rejected', target: gpuTarget });
  await rejects(() => rejectedGpuStore.prepare(rejectedGpuPackage.packageDigest), 'EXECUTION_ISOLATION_UNAVAILABLE');
  const dep = pkg.manifest.layers.find((layer) => layer.role === 'dependency').files[0];
  const depPath = path.join(root, 'blobs', dep.digest.slice(7));
  const original = await readFile(depPath);
  await writeFile(depPath, 'corrupt');
  await rejects(() => store.verifyAdmission(request), 'PACKAGE_CONTENT_CHANGED');
  await writeFile(depPath, original);
  for (const backendId of ['local-test-queue', 'alternate-cloud-contract']) {
    const tasks = new Map(); let executions = 0;
    const backend = {
      capabilities: async () => ({ backendId, queryIsReadOnly: true, idempotentSubmission: true, targets: [target], adapters: [adapterDescriptor] }),
      submit: async (value) => { if (!tasks.has(value.requestId)) { executions += 1; tasks.set(value.requestId, { taskId: 't1', status: 'queued' }); } return tasks.get(value.requestId); },
      get: async () => ({ taskId: 't1', status: 'running' }),
      cancel: async () => ({ taskId: 't1', status: 'cancel_requested' }),
      findByRequestId: async (id) => tasks.get(id) || null,
    };
    const tool = createOperatorTestTool({ backend, packages: store });
    await tool.submit(request); await tool.submit(request);
    await tool.get('t1'); await tool.findByRequestId('r1', 'm1');
    assert.equal(executions, 1); checks += 1;
    assert.equal((await tool.cancel('t1')).status, 'cancel_requested'); checks += 1;
    await rejects(() => tool.submit({ ...request, validated: true, admissionId: contentDigest('untrusted') }), 'PACKAGE_NOT_ADMITTED');
  }
  // Compose the production queue and package port: a queue-only backend fixture
  // missed that the intermediate tool discarded the real timeout reason.
  for (const mode of ['user', 'deadline']) {
    let cancellation;
    const remoteId = 'cancel-' + mode;
    const backend = {
      capabilities: async () => ({ backendId: 'cancel-context', queryIsReadOnly: true, idempotentSubmission: true, targets: [target], adapters: [adapterDescriptor] }),
      submit: async () => ({ taskId: remoteId, status: 'queued' }),
      get: async () => ({ taskId: remoteId, status: 'running' }),
      cancel: async (taskId, options) => {
        cancellation = { taskId, ...options };
        return { taskId, status: 'cancelled', completedAt: new Date().toISOString(), resourceRelease: { confirmed: true } };
      },
      findByRequestId: async () => ({ taskId: remoteId, status: 'running' }),
    };
    const queue = createOperatorTestQueue({ filePath: path.join(root, 'cancel-' + mode + '.jsonl'), serviceClient: createOperatorTestTool({ backend, packages: store }) });
    try {
      const task = await queue.submit({ ...request, operator: 'cancel-context', matrix: { environments: ['test-cpu'] }, requestId: remoteId, limits: { timeoutSeconds: mode === 'deadline' ? 1 : 60 } });
      await queue.process();
      assert.equal((await queue.readTask(task.taskId)).remoteTaskId, remoteId);
      if (mode === 'user') await queue.cancel(task.taskId);
      const until = Date.now() + 5000;
      let result;
      do {
        result = await queue.readTask(task.taskId);
        if (['failed', 'cancelled'].includes(result.status)) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      } while (Date.now() < until);
      assert.equal(result.status, mode === 'deadline' ? 'failed' : 'cancelled');
      assert.equal(cancellation.taskId, remoteId);
      assert.equal(cancellation.reason, result.cancelReason, 'backend receipt must retain the cancellation reason produced by the queue');
      assert.ok(Number.isFinite(Date.parse(cancellation.deadline)), 'the bounded cancel request deadline reaches the backend');
      assert.ok(cancellation.signal instanceof AbortSignal);
      assert.deepEqual(result.payload, task.payload);
      assert.equal(result.deadlineAt, task.deadlineAt);
      assert.equal(result.resourceRelease.confirmed, true);
      if (mode === 'deadline') assert.equal(result.error.category, 'timeout');
      const repeated = await queue.cancel(task.taskId);
      assert.equal(repeated.completedAt, result.completedAt);
      assert.equal(repeated.cancelReason, result.cancelReason);
      checks += 1;
    } finally { await queue.dispose(); }
  }
  // Real first and nested admission checks share the queue's original submit
  // allowance. Backend admission remains a CPU port, never hardware evidence.
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  let nestedSubmits = 0, firstVerifications = 0, secondVerifications = 0, forwardedSubmit;
  const nestedTool = createOperatorTestTool({ requestTimeoutMs: 80,
    packages: { prepare: store.prepare, verifyAdmission: async value => {
      firstVerifications += 1; await wait(100); return store.verifyAdmission(value);
    } },
    backend: {
      capabilities: async () => ({ backendId: 'nested-admission', queryIsReadOnly: true,
        idempotentSubmission: true, targets: [target], adapters: [adapterDescriptor] }),
      submit: async (value, options) => {
        nestedSubmits += 1; forwardedSubmit = { ...options, receivedAt: Date.now() };
        await wait(140); await store.verifyAdmission(value); secondVerifications += 1;
        return { taskId: 'nested-admitted', status: 'completed', resourceRelease: { confirmed: true } };
      },
      get: async () => null, cancel: async () => null, findByRequestId: async () => null,
    },
  });
  const nestedQueue = createOperatorTestQueue({ filePath: path.join(root, 'nested-admission.jsonl'),
    serviceClient: nestedTool, ioTimeoutMs: 50, submitTimeoutMs: 1_200 });
  try {
    const task = await nestedQueue.submit({ ...request, requestId: 'nested-admission', operator: 'identity', matrix: { environments: ['test-cpu'] } });
    const second = await nestedQueue.submit({ ...request, requestId: 'nested-waiting', operator: 'identity', matrix: { environments: ['test-cpu'] } });
    const claim = (await nestedQueue.dispatch()).dispatchClaim;
    const result = await nestedQueue.process();
    assert.equal(result.status, 'completed', 'nested package admission is not capped by the ordinary 80ms request allowance');
    assert.equal(forwardedSubmit.deadline, claim.deadline);
    assert.ok(forwardedSubmit.timeoutMs > 80 && forwardedSubmit.timeoutMs < 1_100, 'first verification consumes the original submit allowance');
    assert.ok(Math.abs(forwardedSubmit.timeoutMs - (Date.parse(claim.deadline) - forwardedSubmit.receivedAt)) < 20);
    assert.ok(forwardedSubmit.signal instanceof AbortSignal);
    assert.equal(result.deadlineAt, task.deadlineAt);
    assert.deepEqual(result.payload, task.payload);
    assert.equal((await nestedQueue.readTask(second.taskId)).status, 'waiting');
    assert.equal(nestedSubmits, 1); assert.equal(firstVerifications, 1); assert.equal(secondVerifications, 1);
    checks += 1;
  } finally { await nestedQueue.dispose(); }

  // Submission guards use explicit CPU ports to put expiry/abort at exact
  // boundaries; these do not fabricate a measured baseline or package receipt.
  const fixtureManifest = { target, adapter: adapterDescriptor };
  const fixtureAdmission = { manifest: fixtureManifest, admission: { preparedArtifactDigest: h } };
  const caps = { backendId: 'submit-boundary', queryIsReadOnly: true,
    idempotentSubmission: true, targets: [target], adapters: [adapterDescriptor] };
  const makeSubmitTool = ({ verify = async () => fixtureAdmission, capabilities = async () => caps,
    submit = async () => ({ taskId: 'boundary-task', status: 'queued' }), requestTimeoutMs = 200, ...other } = {}) =>
    createOperatorTestTool({ requestTimeoutMs, packages: { prepare: async () => {}, verifyAdmission: verify },
      backend: { capabilities, submit, get: async () => null, cancel: async () => null,
        findByRequestId: async () => null, ...other } });
  for (const boundary of ['admission', 'capabilities']) {
    let submits = 0;
    const tool = makeSubmitTool({
      verify: async () => { if (boundary === 'admission') await wait(100); return fixtureAdmission; },
      capabilities: async () => { if (boundary === 'capabilities') await wait(100); return caps; },
      submit: async () => { submits += 1; return { taskId: 'forbidden', status: 'queued' }; },
    });
    await rejects(() => tool.submit(request, { deadline: new Date(Date.now() + 60).toISOString() }), 'TEST_TOOL_REQUEST_TIMEOUT');
    assert.equal(submits, 0, boundary + ' cannot renew the original deadline before backend submit'); checks += 1;
  }
  for (const boundary of ['before', 'admission', 'capabilities']) {
    const controller = new AbortController(); let submits = 0;
    const tool = makeSubmitTool({
      verify: async () => { if (boundary === 'admission') controller.abort(); return fixtureAdmission; },
      capabilities: async () => { if (boundary === 'capabilities') controller.abort(); return caps; },
      submit: async () => { submits += 1; return { taskId: 'forbidden', status: 'queued' }; },
    });
    if (boundary === 'before') controller.abort();
    await rejects(() => tool.submit(request, { signal: controller.signal, deadline: new Date(Date.now() + 1_000).toISOString() }), 'TEST_TOOL_REQUEST_ABORTED');
    assert.equal(submits, 0, boundary + ' abort prevents a new backend submit'); checks += 1;
  }
  let invalidVerifications = 0;
  const invalidTool = makeSubmitTool({ verify: async () => { invalidVerifications += 1; return fixtureAdmission; } });
  for (const deadline of [null, '', 'invalid'])
    await rejects(() => invalidTool.submit(request, { deadline }), 'TEST_TOOL_SUBMIT_DEADLINE_INVALID');
  assert.equal(invalidVerifications, 0); checks += 1;
  const cappedRequest = { ...request, deadline: new Date(Date.now() + 1_000).toISOString() };
  let cappedOptions;
  const cappedTool = makeSubmitTool({ submit: async (_value, options) => { cappedOptions = options; return { taskId: 'capped', status: 'queued' }; } });
  await cappedTool.submit(cappedRequest, { deadline: new Date(Date.now() + 5_000).toISOString() });
  assert.equal(cappedOptions.deadline, cappedRequest.deadline); checks += 1;

  // A caller abort also reaches a submit already in progress; no side effect
  // or late receipt is classified as released merely because the signal fired.
  const controller = new AbortController(); let entered, inFlightSignal;
  const inFlightTool = makeSubmitTool({ submit: async (_value, { signal }) => {
    inFlightSignal = signal; entered(); return new Promise(() => {});
  } });
  const enteredPromise = new Promise(resolve => { entered = resolve; });
  const abortedSubmit = inFlightTool.submit(request, { signal: controller.signal, deadline: new Date(Date.now() + 1_000).toISOString() });
  const abortAssertion = rejects(() => abortedSubmit, 'TEST_TOOL_REQUEST_ABORTED');
  await enteredPromise; controller.abort(); await abortAssertion;
  assert.equal(inFlightSignal.aborted, true); checks += 1;

  for (const operation of ['submit', 'advance', 'get', 'cancel', 'findByRequestId', 'capabilities']) {
    const never = () => new Promise(() => {});
    const tool = makeSubmitTool({ requestTimeoutMs: 35, [operation]: never });
    const action = operation === 'submit' ? () => tool.submit(request)
      : operation === 'findByRequestId' ? () => tool.findByRequestId('request', 'mission', request)
      : operation === 'capabilities' ? () => tool.capabilities()
      : () => tool[operation]('task', { deadline: new Date(Date.now() + 10_000).toISOString() });
    await assert.rejects(action, error => error.code === 'TEST_TOOL_REQUEST_TIMEOUT'
      && error.details.operation === operation && error.details.timeoutMs === 35); checks += 1;
  }

  // Freeze the injected store clock so validation I/O cannot consume this tiny
  // fixture budget before the hung adapter enters. The real timer must still
  // honor the original absolute deadline, rather than the 30-second default.
  const stalledClock = Date.now();
  const stalledDeadline = new Date(stalledClock + 15).toISOString();
  let observedStalledDeadline;
  let adapterStartedAt;
  let adapterAbortedAfter;
  const stalled = makeStore(path.join(root, 'stalled'), {
    version: '1', languages: ['test-language'], verifyPreparedArtifact: async () => ({ valid: true }),
    prepare: async ({ signal, deadline }) => {
      prepareCount += 1;
      observedStalledDeadline = deadline;
      adapterStartedAt = Date.now();
      return new Promise((resolve) => {
        pendingRelease = () => resolve({ resourceRelease: { confirmed: true } });
        signal.addEventListener('abort', () => { adapterAbortedAfter = Date.now() - adapterStartedAt; /* release remains uncertain */ });
      });
    },
  }, { now: () => new Date(stalledClock) });
  const stalledPackage = await stalled.assemble(input);
  await rejects(() => stalled.prepare(stalledPackage.packageDigest, { deadline: stalledDeadline }), 'PACKAGE_PREPARE_TIMEOUT');
  assert.equal(observedStalledDeadline, stalledDeadline);
  assert.ok(adapterAbortedAfter < 1000, 'the adapter aborts on the original 15ms deadline, not a renewed 30-second budget'); checks += 1;
  const atTimeout = prepareCount;
  await rejects(() => stalled.prepare(stalledPackage.packageDigest), 'PACKAGE_PREPARATION_UNCONFIRMED');
  await rejects(() => makeStore(path.join(root, 'stalled')).prepare(stalledPackage.packageDigest), 'PACKAGE_PREPARATION_UNCONFIRMED');
  assert.equal(prepareCount, atTimeout); checks += 1;
  pendingRelease();
  const releaseUntil = Date.now() + 5000;
  let releasedRecord;
  do {
    releasedRecord = JSON.parse(await readFile(path.join(root, 'stalled', 'preparations', stalledPackage.packageDigest.slice(7) + '.json'), 'utf8'));
    if (releasedRecord.resourceRelease?.confirmed === true) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  } while (Date.now() < releaseUntil);
  assert.equal(releasedRecord.resourceRelease?.confirmed, true);
  const recovered = await makeStore(path.join(root, 'stalled')).prepare(stalledPackage.packageDigest);
  assert.equal(recovered.status, 'ready'); checks += 1;
  let aborted = false;
  const hung = createOperatorTestTool({ packages: store, requestTimeoutMs: 10, backend: {
    capabilities: async () => ({}), submit: async () => {}, cancel: async () => {}, findByRequestId: async () => null,
    get: async (_id, { signal }) => { signal.addEventListener('abort', () => { aborted = true; }); return new Promise(() => {}); },
  } });
  await rejects(() => hung.get('hung'), 'TEST_TOOL_REQUEST_TIMEOUT');
  assert.equal(aborted, true); checks += 1;

  const oldVerifier = adapter.verifyPreparedArtifact;
  adapter.verifyPreparedArtifact = async () => ({ valid: false });
  await rejects(() => store.verifyAdmission(request), 'PACKAGE_PREPARED_ARTIFACT_CHANGED');
  adapter.verifyPreparedArtifact = oldVerifier;
  adapter.version = '2';
  await rejects(() => store.verifyAdmission(request), 'PACKAGE_ADAPTER_UNSUPPORTED');
  adapter.version = '1';
  const wrongLanguage = await store.assemble({ ...input, language: 'rust' });
  await rejects(() => store.prepare(wrongLanguage.packageDigest), 'PACKAGE_ADAPTER_UNSUPPORTED');

  const preparationFile = path.join(root, 'preparations', pkg.packageDigest.slice(7) + '.json');
  const savedPreparation = await readFile(preparationFile);
  for (const corrupt of [{}, { packageDigest: pkg.packageDigest, preparationId: 'p', status: 'rejected', resourceRelease: { confirmed: false } }]) {
    await writeFile(preparationFile, JSON.stringify(corrupt));
    await rejects(() => store.prepare(pkg.packageDigest), 'PACKAGE_PREPARATION_UNCONFIRMED');
  }
  await writeFile(preparationFile, savedPreparation);
  for (const directory of ['blobs', 'manifests', 'admissions', 'preparations']) {
    const junctionRoot = path.join(root, 'junction-' + directory);
    const outside = path.join(root, 'outside-' + directory);
    await mkdir(junctionRoot); await mkdir(outside);
    const junctionStore = makeStore(junctionRoot);
    let junctionPackage;
    if (['admissions', 'preparations'].includes(directory)) junctionPackage = await junctionStore.assemble(input);
    const junction = path.join(junctionRoot, directory);
    await symlink(outside, junction, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      await rejects(() => junctionPackage ? junctionStore.prepare(junctionPackage.packageDigest) : junctionStore.assemble(input), 'PACKAGE_STORAGE_UNSAFE');
      assert.deepEqual(await readdir(outside), []); checks += 1;
    } finally { await unlink(junction); }
  }
  let lookups = 0;
  let validationClock = Date.now();
  const slowRoot = path.join(root, 'late-validation');
  const slowStore = createExecutionPackageStore({
    rootDir: slowRoot, adapters: { [adapterDescriptor.id]: adapter },
    now: () => new Date(validationClock),
    environments: { resolve: async () => { lookups += 1; if (lookups >= 3) validationClock += 40; return environment; } },
  });
  const latePackage = await slowStore.assemble(input);
  await rejects(() => slowStore.prepare(latePackage.packageDigest, { timeoutMs: 25 }), 'PACKAGE_PREPARE_TIMEOUT');
  const lateRecord = JSON.parse(await readFile(path.join(slowRoot, 'preparations', latePackage.packageDigest.slice(7) + '.json')));
  assert.equal(lateRecord.status, 'rejected'); checks += 1;

  let lateRelease;
  const recoveryRoot = path.join(root, 'authoritative-recovery');
  const unknownAdapter = { ...adapter, prepare: () => new Promise((resolve) => { lateRelease = () => resolve({ resourceRelease: { confirmed: true } }); }) };
  const recoveryClock = Date.now();
  const unknownStore = makeStore(recoveryRoot, unknownAdapter, { now: () => new Date(recoveryClock) });
  const unknownPackage = await unknownStore.assemble(input);
  await rejects(() => unknownStore.prepare(unknownPackage.packageDigest, { timeoutMs: 15 }), 'PACKAGE_PREPARE_TIMEOUT');
  let recoveryInspectionCalls = 0;
  const recoveryDeadline = new Date(Date.now() + 1000).toISOString();
  const authoritativeAdapter = { ...adapter, inspectPreparation: async ({ preparationId, deadline }) => {
    recoveryInspectionCalls++;
    assert.ok(Date.parse(deadline) <= Date.parse(recoveryDeadline), 'original recovery inspection deadline reaches the owning adapter');
    return { preparationId, status: 'cancelled', resourceRelease: { confirmed: true } };
  } };
  const restarted = makeStore(recoveryRoot, authoritativeAdapter);
  await rejects(() => restarted.reconcilePreparation(unknownPackage.packageDigest, { deadline: new Date(Date.now() - 1).toISOString() }), 'PACKAGE_INSPECTION_TIMEOUT');
  assert.equal(recoveryInspectionCalls, 0, 'expired recovery starts no owning-adapter inspection'); checks += 1;
  assert.equal((await restarted.reconcilePreparation(unknownPackage.packageDigest, { deadline: recoveryDeadline })).status, 'rejected'); checks += 1;
  const newAdmission = await restarted.prepare(unknownPackage.packageDigest);
  lateRelease();
  await new Promise((resolve) => setTimeout(resolve, 40));
  const currentRecord = JSON.parse(await readFile(path.join(recoveryRoot, 'preparations', unknownPackage.packageDigest.slice(7) + '.json')));
  assert.equal(currentRecord.admissionId, newAdmission.admissionId, 'late old preparation cannot overwrite new admission'); checks += 1;

  // A released reference keeps its expired graded admission. A separate,
  // source-bound diagnostic uses one original 180-second allowance and never
  // builds/loads again. These are trusted CPU ports, not hardware evidence.
  {
    let instant = Date.now(), diagnosticEnvironment = { id: input.environmentId, digest: h, target,
      isolation: { kind: 'container', enforced: true }, observed: { runnerDigest: h } };
    let validArtifact = true, builds = 0, inspections = 0;
    const diagnosticRoot = path.join(root, 'released-reference');
    const diagnosticStore = createExecutionPackageStore({ rootDir: diagnosticRoot, now: () => new Date(instant), admissionTtlMs: 1000,
      environments: { resolve: async () => { inspections += 1; return diagnosticEnvironment; } },
      adapters: { [adapterDescriptor.id]: { ...adapter,
        prepare: async ({ packageDigest }) => { builds += 1; return { status: 'ready', packageDigest,
          environmentDigest: h, preparedArtifactDigest: h, resourceRelease: { confirmed: true } }; },
        verifyPreparedArtifact: async () => ({ valid: validArtifact }) } } });
    const material = await diagnosticStore.assemble(input), originalAdmission = await diagnosticStore.prepare(material.packageDigest);
    const originalPayload = { ...request, requestId: 'original-reference', purpose: 'baseline',
      packageDigest: material.packageDigest, admissionId: originalAdmission.admissionId, preparedArtifactDigest: h,
      target, build: {}, adapter: adapterDescriptor, matrix: { testSpec: input.acceptance.testSpec },
      runPy: 'candidate', oracleRunPy: 'independent-oracle', deadline: new Date(instant + 600000).toISOString() };
    const executionPackage = Object.fromEntries(['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest',
      'acceptanceDigest', 'workspaceId', 'target', 'build', 'adapter'].map(key => [key, originalPayload[key]]));
    const originalTask = { taskId: 'queue_reference', remoteTaskId: 'backend_reference', status: 'completed',
      executionStartedAt: new Date(instant + 100).toISOString(), completedAt: new Date(instant + 200).toISOString(),
      resourceRelease: { confirmed: true }, payload: originalPayload,
      result: { status: 'completed', publishable: false, executionPackage,
        correctness: { passed: true, coverage: { complete: true } }, benchmark: [{ profile: 'primary', usable: false }],
        oracleDigest: contentDigest('independent-oracle'), environment: { liveHardware: true, executionPackage,
          targetProbe: diagnosticEnvironment.observed }, measurementBinding: { candidateSourceDigest: contentDigest('candidate'),
          oracleDigest: contentDigest('independent-oracle'), binding: { candidateDigest: h, runId: originalPayload.requestId,
            taskId: 'backend_reference', semanticDigest: h, sourceRunId: null } } } };
    const requestFor = task => ({ ...structuredClone(task.payload), requestId: 'analysis_' + contentDigest(canonicalJson({
      mode: 'released-reference/v1', sourceTaskId: task.taskId })).slice(7),
      mode: 'released-reference/v1', purpose: 'analysis', analysisOnly: true, checks: ['diagnostics'],
      analysisSource: { queueTaskId: task.taskId, backendTaskId: task.remoteTaskId, sourcePurpose: 'baseline',
        sourceResultDigest: contentDigest(canonicalJson(task.result)), candidateSourceDigest: task.result.measurementBinding.candidateSourceDigest },
      deadline: new Date(instant + 180000).toISOString(), limits: { timeoutSeconds: 180 } });
    const originalAdmissionPath = path.join(diagnosticRoot, 'admissions', originalAdmission.admissionId.slice(7) + '.json');
    const originalPreparationPath = path.join(diagnosticRoot, 'preparations', material.packageDigest.slice(7) + '.json');
    const beforeAdmission = await readFile(originalAdmissionPath), beforePreparation = await readFile(originalPreparationPath);
    instant += 2000;
    await rejects(() => diagnosticStore.verifyAdmission(originalPayload), 'PACKAGE_ADMISSION_EXPIRED');
    const diagnostic = requestFor(originalTask);
    const minted = await diagnosticStore.prepareReferenceAnalysis({ request: diagnostic, sourceTask: originalTask });
    assert.notEqual(minted.admissionId, originalAdmission.admissionId); checks += 1;
    assert.deepEqual(Object.keys(minted).sort(), ['admissionId', 'deadline', 'preparedArtifactDigest', 'timeoutSeconds']); checks += 1;
    const bound = { ...diagnostic, ...minted, limits: { timeoutSeconds: minted.timeoutSeconds } }; delete bound.timeoutSeconds;
    const inspected = await diagnosticStore.verifyAdmission(bound);
    assert.equal(inspected.admission.analysisScope.sourceAdmissionId, originalAdmission.admissionId); checks += 1;
    assert.equal(inspected.admission.analysisScope.sourceResultDigest, diagnostic.analysisSource.sourceResultDigest); checks += 1;
    assert.equal(builds, 1, 'diagnostic preparation and dispatch must not run adapter.prepare'); checks += 1;
    assert.deepEqual(await readFile(originalAdmissionPath), beforeAdmission); checks += 1;
    assert.deepEqual(await readFile(originalPreparationPath), beforePreparation); checks += 1;
    instant += 1000;
    assert.deepEqual(await diagnosticStore.prepareReferenceAnalysis({ request: requestFor(originalTask), sourceTask: originalTask }), minted,
      'a repeated source/mode keeps the first exact deadline and admission'); checks += 1;
    await rejects(() => diagnosticStore.verifyAdmission({ ...bound, purpose: 'baseline', analysisOnly: false, checks: ['correctness', 'benchmark'] }), 'PACKAGE_ANALYSIS_SOURCE_CONFLICT');
    await rejects(() => diagnosticStore.verifyAdmission({ ...bound, deadline: new Date(instant + 180000).toISOString() }), 'PACKAGE_ANALYSIS_SCOPE_CONFLICT');
    await rejects(() => diagnosticStore.verifyAdmission({ ...bound, analysisSource: { ...bound.analysisSource, sourceResultDigest: h } }), 'PACKAGE_ANALYSIS_SOURCE_CONFLICT');
    await rejects(() => diagnosticStore.verifyAdmission({ ...bound, runPy: 'changed' }), 'PACKAGE_ANALYSIS_SOURCE_CONFLICT');
    await rejects(() => diagnosticStore.prepareReferenceAnalysis({ request: { ...requestFor(originalTask), reason: 'changed' }, sourceTask: originalTask }), 'PACKAGE_ANALYSIS_SCOPE_CONFLICT');
    const expiredAtStart = structuredClone(originalTask); expiredAtStart.taskId = 'expired_reference';
    expiredAtStart.executionStartedAt = originalAdmission.expiresAt; expiredAtStart.completedAt = new Date(Date.parse(originalAdmission.expiresAt) + 100).toISOString();
    await rejects(() => diagnosticStore.prepareReferenceAnalysis({ request: requestFor(expiredAtStart), sourceTask: expiredAtStart }), 'PACKAGE_ADMISSION_EXPIRED');
    const unreleased = structuredClone(originalTask); unreleased.taskId = 'unreleased_reference'; unreleased.resourceRelease.confirmed = false;
    await rejects(() => diagnosticStore.prepareReferenceAnalysis({ request: requestFor(unreleased), sourceTask: unreleased }), 'PACKAGE_RECORDED_EXECUTION_UNAVAILABLE');
    const forgedResult = structuredClone(originalTask); forgedResult.taskId = 'foreign_reference'; forgedResult.result.executionPackage.admissionId = h;
    await rejects(() => diagnosticStore.prepareReferenceAnalysis({ request: requestFor(forgedResult), sourceTask: forgedResult }), 'PACKAGE_RECORDED_EXECUTION_CONFLICT');
    validArtifact = false;
    await rejects(() => diagnosticStore.verifyAdmission(bound), 'PACKAGE_PREPARED_ARTIFACT_CHANGED'); validArtifact = true;
    diagnosticEnvironment = { ...diagnosticEnvironment, digest: contentDigest('changed diagnostic environment') };
    await rejects(() => diagnosticStore.verifyAdmission(bound), 'PACKAGE_ENVIRONMENT_CHANGED'); diagnosticEnvironment = { ...diagnosticEnvironment, digest: h };
    instant = Date.parse(minted.deadline);
    const inspectionCount = inspections;
    await rejects(() => diagnosticStore.prepareReferenceAnalysis({ request: requestFor(originalTask), sourceTask: originalTask }), 'PACKAGE_ADMISSION_EXPIRED');
    assert.equal(inspections, inspectionCount, 'expired diagnostic allowance does not start another environment inspection'); checks += 1;
    await rejects(() => diagnosticStore.verifyAdmission(bound), 'PACKAGE_ADMISSION_EXPIRED');
    assert.equal(builds, 1); checks += 1;
    assert.deepEqual(await readFile(originalAdmissionPath), beforeAdmission); assert.deepEqual(await readFile(originalPreparationPath), beforePreparation); checks += 1;
  }
  console.log('[execution-package-store] ' + checks + ' content/admission/backend/timeout checks passed (contract doubles; no OS isolation claim)');
} finally {
  pendingRelease?.();
  await rm(root, { recursive: true, force: true });
}
