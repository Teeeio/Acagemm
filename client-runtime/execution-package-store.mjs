import { randomUUID } from 'node:crypto';
import { mkdir, readFile, lstat, rename, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { capabilityRequiresLanguageQualification } from './target-capability-registry.mjs';
import { canonicalJson, contentDigest, assertPackagePath, assertContentDigest, validateExecutionManifest, assertAdmissionBinding, referenceAnalysisRequestDigest, RELEASED_REFERENCE_ANALYSIS_MODE, EXECUTION_PACKAGE_FORMAT, EXECUTION_ADMISSION_FORMAT, EXECUTION_VALIDATOR_VERSION } from './execution-package-contract.mjs';

// Legacy public alias: the same pure binding now owned by the domain contract.
export { contentDigest };
const jsonDigest = (value) => contentDigest(canonicalJson(value));
const fail = (code, message, details = {}) => Object.assign(new Error(message), { code, status: 422, retryable: false, details });
const locks = new Map();
const exclusive = (key, operation) => {
  key = process.platform === 'win32' ? key.toLowerCase() : key;
  const result = (locks.get(key) || Promise.resolve()).then(operation, operation);
  const tail = result.catch(() => {});
  locks.set(key, tail);
  return result.finally(() => { if (locks.get(key) === tail) locks.delete(key); });
};
const ensureDirectoryTree = async (directory, { create = false } = {}) => {
  const absolute = path.resolve(directory);
  let current = path.parse(absolute).root;
  for (const part of path.relative(current, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let info;
    try { info = await lstat(current); }
    catch (error) {
      if (error.code !== 'ENOENT' || !create) throw error;
      try { await mkdir(current); } catch (createError) { if (createError.code !== 'EEXIST') throw createError; }
      info = await lstat(current);
    }
    if (!info.isDirectory() || info.isSymbolicLink()) throw fail('PACKAGE_STORAGE_UNSAFE', 'Package storage ancestors must be real directories, never symlinks or junctions.');
  }
};
const readRegular = async (file) => {
  await ensureDirectoryTree(path.dirname(file));
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1) throw fail('PACKAGE_STORAGE_UNSAFE', 'Package storage must contain regular files only.');
  return readFile(file);
};
const atomicJson = async (file, value) => {
  await ensureDirectoryTree(path.dirname(file), { create: true });
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, canonicalJson(value) + '\n', { flag: 'wx' });
    await ensureDirectoryTree(path.dirname(file));
    try { await readRegular(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await rename(temporary, file);
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
};
const parse = async (file) => JSON.parse(await readRegular(file));

// MVP-only execution policy. A shared host GPU is deliberately opt-in and is
// never treated as an isolation boundary or publishable hardware evidence.
const hasAdmittedExecutionBoundary = (environment, target) => {
  const kind = environment?.isolation?.kind;
  if (environment?.isolation?.enforced === true
    && ['container', 'namespace', 'appcontainer', 'windows-sandbox'].includes(kind)) return true;
  if (kind === 'shared-host-accelerator') return environment?.isolation?.enforced === false
    && environment?.policy?.allowSharedHostAccelerator === true && environment?.policy?.publishable === false
    && environment?.policy?.packageBoundary === 'adapter-enforced'
    && ((environment?.id === 'local-metax-c500' && target?.platform === 'metax-maca' && target?.device === 'gpu')
      || (environment?.id === 'local-ascend910b' && target?.platform === 'ascend-cann' && target?.device === 'npu')
      || (environment?.id === 'musa-mtt' && target?.platform === 'musa-mtt' && target?.device === 'gpu'));
  return kind === 'shared-host-gpu'
    && environment?.isolation?.enforced === false
    && environment?.policy?.allowSharedHostGpu === true
    && target?.device === 'gpu'
    && environment?.policy?.packageBoundary === 'adapter-enforced';
};

const inspectWithin = async (query, timeoutMs = 5000) => {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw fail('PACKAGE_INSPECTION_TIMEOUT', 'Inspection deadline has expired.');
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => query({ signal: controller.signal, deadline: new Date(Date.now() + timeoutMs).toISOString() })),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = fail('PACKAGE_INSPECTION_TIMEOUT', 'Read-only adapter inspection exceeded its deadline.');
          controller.abort(error);
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } finally { clearTimeout(timer); }
};

const decode = (value) => {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (value?.encoding === 'utf8' && typeof value.content === 'string') return Buffer.from(value.content, 'utf8');
  if (value?.encoding === 'base64' && typeof value.content === 'string' && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.content)) return Buffer.from(value.content, 'base64');
  throw fail('PACKAGE_FILE_ENCODING_INVALID', 'Files require UTF-8 text or canonical base64 bytes.');
};

// Trusted adapter boundary. Environment.resolve must inspect the actual locked
// runtime/layers, not return the caller's environment declaration.
export const createExecutionPackageStore = ({ rootDir, environments, adapters, now = () => new Date(), admissionTtlMs = 60 * 60 * 1000, inspectionTimeoutMs = 5000 } = {}) => {
  if (!rootDir || typeof environments?.resolve !== 'function' || !adapters) throw new TypeError('Package store requires rootDir, trusted environments and language adapters.');
  if (!path.isAbsolute(rootDir) || path.resolve(rootDir) === path.parse(path.resolve(rootDir)).root) throw new TypeError('Package store requires a specific absolute private directory.');
  if (!Number.isSafeInteger(admissionTtlMs) || admissionTtlMs <= 0 || admissionTtlMs > 86400000) throw new TypeError('Admission TTL must be a positive integer no longer than one day.');
  if (!Number.isSafeInteger(inspectionTimeoutMs) || inspectionTimeoutMs < 100 || inspectionTimeoutMs > 120000) throw new TypeError('Inspection timeout must be between 100ms and 120s.');
  const root = path.resolve(rootDir);
  const named = (kind, digest) => path.join(root, kind, assertContentDigest(digest).slice(7) + '.json');
  const blobPath = (digest) => path.join(root, 'blobs', assertContentDigest(digest).slice(7));
  const readBlob = async (digest) => {
    const bytes = await readRegular(blobPath(digest));
    if (contentDigest(bytes) !== digest) throw fail('PACKAGE_CONTENT_CHANGED', 'Stored package bytes do not match their digest.', { digest });
    return bytes;
  };
  const storeBlob = async (bytes) => {
    const digest = contentDigest(bytes);
    await ensureDirectoryTree(path.join(root, 'blobs'), { create: true });
    try { await writeFile(blobPath(digest), bytes, { flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; await readBlob(digest); }
    return digest;
  };
  const assertEnvironmentBinding = (manifest, environment) => {
    if (!environment || environment.digest !== manifest.environment.digest) throw fail('PACKAGE_ENVIRONMENT_CHANGED', 'Locked runtime/dependency environment changed; validate a new package.');
    if (canonicalJson(environment.target) !== canonicalJson(manifest.target)) throw fail('PACKAGE_TARGET_UNSUPPORTED', 'Package target does not match the locked environment.');
    assertImplementationQualification(manifest.environment.id, manifest.build, environment);
    return environment;
  };
  const assertImplementationQualification = (environmentId, build, environment) => {
    const language = build?.implementationLanguage;
    if (!capabilityRequiresLanguageQualification(environmentId, language)) return;
    const qualified = environment?.implementationQualification;
    if (qualified?.schemaVersion !== 'operator-studio.shared-gpu-implementation-qualification/v1'
      || qualified.status !== 'ready' || qualified.implementationLanguage !== language
      || qualified.binding?.implementationLanguage !== language || qualified.binding?.environmentId !== environmentId
      || qualified.probeOnly !== true || qualified.publishable !== false || qualified.resourceRelease?.confirmed !== true
      || qualified.qualificationInputDigest !== qualified.binding?.qualificationInputDigest)
      throw fail('PACKAGE_LANGUAGE_UNSUPPORTED', 'The exact implementation language has no released target qualification.', { environmentId, language });
  };
  const inspectEnvironment = (query, deadline = null) => inspectWithin(options => query({ ...options,
    ...(deadline == null ? {} : { deadline: new Date(Math.min(Date.parse(options.deadline), Date.parse(deadline))).toISOString() }) }),
    Math.min(inspectionTimeoutMs, deadline == null ? Infinity : Date.parse(deadline) - now().getTime()));
  const implementationOptions = build => Object.hasOwn(build || {}, 'implementationLanguage')
    ? { implementationLanguage: build.implementationLanguage } : {};
  const resolveEnvironment = async (manifest, deadline = null) => assertEnvironmentBinding(manifest,
    await inspectEnvironment(options => environments.resolve(manifest.environment.id, { ...options, ...implementationOptions(manifest.build) }), deadline));
  const readPreparationEnvironment = async (adapter, environmentId, deadline = null, forPreparation = false) => {
    if (adapter?.preparationEnvironmentObservationVersion !== 1
      || typeof environments.readPreparationEnvironment !== 'function'
      || typeof environments.capturePreparationObservationContext !== 'function'
      || typeof environments.acceptPreparedObservation !== 'function') return null;
    const expected = await inspectEnvironment(options => environments.readPreparationEnvironment(environmentId, { ...options, ...(forPreparation ? { forPreparation: true } : {}) }), deadline);
    if (expected != null && expected.id !== environmentId) throw fail('PACKAGE_ENVIRONMENT_CHANGED', 'Expected preparation identity belongs to another environment.');
    return expected;
  };
  // CPU/file-only inspection admits analysis while another task owns the device.
  // The existing execution path still verifies current environment and admission.
  const inspectSource = async (packageDigest) => {
    const manifest = validateExecutionManifest(await parse(named('manifests', packageDigest)));
    if (jsonDigest(manifest) !== packageDigest) throw fail('PACKAGE_MANIFEST_CHANGED', 'Manifest content does not match package identity.');
    for (const layer of manifest.layers) {
      if (jsonDigest({ role: layer.role, files: layer.files }) !== layer.digest) throw fail('PACKAGE_LAYER_CHANGED', 'Layer content does not match its identity.');
      for (const file of layer.files) {
        const bytes = await readBlob(file.digest);
        if (bytes.length !== file.size) throw fail('PACKAGE_FILE_SIZE_CHANGED', 'File byte count changed.', { path: file.path });
      }
    }
    const specification = JSON.parse(await readBlob(manifest.acceptance.testSpecDigest));
    if (jsonDigest(specification) !== manifest.acceptance.testSpecDigest) throw fail('PACKAGE_TEST_SPEC_CHANGED', 'Frozen test specification changed.');
    return { manifest, testSpec: specification };
  };
  const validateWithin = async (packageDigest, deadline = null) => {
    const source = await inspectSource(packageDigest);
    return { ...source, environment: await resolveEnvironment(source.manifest, deadline) };
  };
  const validate = packageDigest => validateWithin(packageDigest);
  const assemble = async (input, { deadline = null } = {}) => {
    // This trusted expected identity only binds bytes. Current qualification is
    // still mandatory in preparation and every ordinary admission verification.
    const environment = await readPreparationEnvironment(registeredAdapterFor(input), input.environmentId, deadline)
      || await inspectEnvironment((options) => environments.resolve(input.environmentId, { ...options, ...implementationOptions(input.build) }), deadline);
    if (!environment?.digest || !environment.target) throw fail('PACKAGE_ENVIRONMENT_UNKNOWN', 'Choose a registered locked environment.');
    assertImplementationQualification(input.environmentId, input.build, environment);
    const layers = [];
    const contents = [];
    for (const [role, files] of [['candidate', input.candidateFiles], ['dependency', input.dependencyFiles || {}], ['acceptance', input.acceptance?.files]]) {
      if (!files || typeof files !== 'object' || Array.isArray(files)) throw fail('PACKAGE_FILES_INVALID', 'Each layer requires an explicit path-to-content map.');
      const descriptors = [];
      for (const name of Object.keys(files).sort()) {
        assertPackagePath(name);
        const bytes = decode(files[name]);
        const digest = contentDigest(bytes);
        descriptors.push({ path: name, type: 'file', size: bytes.length, digest });
        contents.push(bytes);
      }
      layers.push({ role, id: role, digest: jsonDigest({ role, files: descriptors }), files: descriptors });
    }
    const specBytes = Buffer.from(canonicalJson(input.acceptance?.testSpec), 'utf8');
    const manifest = validateExecutionManifest({
      format: EXECUTION_PACKAGE_FORMAT, schemaVersion: 1, language: input.language,
      adapter: input.adapter, binding: input.binding,
      environment: { id: input.environmentId, digest: environment.digest },
      target: environment.target, build: input.build || {},
      entrypoints: { candidate: input.candidateEntrypoint, acceptance: input.acceptance?.entrypoint },
      layers, acceptance: { digest: layers[2].digest, testSpecDigest: contentDigest(specBytes), semanticDigest: input.acceptance?.semanticDigest },
    });
    const packageDigest = jsonDigest(manifest);
    for (const bytes of [...contents, specBytes]) await storeBlob(bytes);
    await exclusive(named('manifests', packageDigest), async () => {
      try {
        if (canonicalJson(await parse(named('manifests', packageDigest))) !== canonicalJson(manifest)) throw fail('PACKAGE_MANIFEST_CHANGED', 'Existing package record is corrupt.');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await atomicJson(named('manifests', packageDigest), manifest);
      }
    });
    return { packageDigest, manifest };
  };
  const registeredAdapterFor = (manifest) => {
    const adapter = adapters[manifest.adapter?.id];
    return adapter && adapter.version === manifest.adapter.version && adapter.languages?.includes(manifest.language)
      && typeof adapter.prepare === 'function' && typeof adapter.verifyPreparedArtifact === 'function' ? adapter : null;
  };
  const adapterFor = (manifest) => {
    const adapter = registeredAdapterFor(manifest);
    if (!adapter) throw fail('PACKAGE_ADAPTER_UNSUPPORTED', 'No matching language/adapter and prepared-artifact verifier is registered.');
    return adapter;
  };
  const recordPreparation = (file, preparationId, record) => exclusive(file, async () => {
    const current = await parse(file);
    if (current.preparationId !== preparationId) return false;
    await atomicJson(file, record);
    return true;
  });
  const prepare = async (packageDigest, { timeoutMs = 30000, deadline: originalDeadline = null, retryReleasedFailure = true } = {}) => {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120000) throw fail('PACKAGE_PREPARE_LIMIT_INVALID', 'Preparation needs a positive deadline no longer than 120 seconds.');
    const startedBudgetMs = now().getTime();
    if (originalDeadline != null && !Number.isFinite(Date.parse(originalDeadline))) throw fail('PACKAGE_PREPARE_LIMIT_INVALID', 'Original preparation deadline must be an absolute timestamp.');
    const deadlineMs = Math.min(startedBudgetMs + timeoutMs, originalDeadline == null ? Infinity : Date.parse(originalDeadline));
    if (deadlineMs <= startedBudgetMs) throw fail('PACKAGE_PREPARE_TIMEOUT', 'Original preparation deadline expired.');
    const { manifest, testSpec } = await inspectSource(packageDigest);
    const recordPath = named('preparations', packageDigest);
    // A released candidate rejection is a terminal observation for these exact
    // bytes. Journal replay must receive it, never launch the same preparation.
    let previousDiagnostic;
    try { previousDiagnostic = await parse(recordPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (previousDiagnostic?.status === 'rejected' && previousDiagnostic.resourceRelease?.confirmed === true
      && previousDiagnostic.packageDigest === packageDigest && previousDiagnostic.preparationDiagnostic) {
      throw Object.assign(fail(previousDiagnostic.error.code, previousDiagnostic.error.message), {
        preparationDiagnostic: previousDiagnostic.preparationDiagnostic, resourceRelease: previousDiagnostic.resourceRelease });
    }
    if (!retryReleasedFailure && previousDiagnostic?.status === 'rejected'
      && previousDiagnostic.packageDigest === packageDigest && previousDiagnostic.resourceRelease?.confirmed === true && previousDiagnostic.error
      && previousDiagnostic.error.code !== 'OPERATOR_TEST_QUEUE_BUSY') {
      throw Object.assign(fail('PACKAGE_PREPARATION_REJECTED', 'Original preparation failed; automatic replay cannot start another attempt.', {
        preparationId: previousDiagnostic.preparationId, startedAt: previousDiagnostic.startedAt,
        deadline: previousDiagnostic.deadline, originalError: previousDiagnostic.error }), { resourceRelease: previousDiagnostic.resourceRelease });
    }
    const adapter = adapterFor(manifest);
    const preparationDeadline = new Date(deadlineMs).toISOString();
    const expectedEnvironment = await readPreparationEnvironment(adapter, manifest.environment.id, preparationDeadline, true);
    let environment = expectedEnvironment ? assertEnvironmentBinding(manifest, expectedEnvironment) : await resolveEnvironment(manifest, preparationDeadline);
    let requirePreparationObservation = expectedEnvironment != null;
    if (!hasAdmittedExecutionBoundary(environment, manifest.target)) {
      throw fail('EXECUTION_ISOLATION_UNAVAILABLE', 'Target lacks an admitted execution boundary. A shared host GPU requires explicit trusted policy and adapter-enforced package boundaries.');
    }
    const startedAt = now().toISOString();
    const preparationId = 'prepare_' + randomUUID();
    const deadline = new Date(deadlineMs).toISOString();
    if (now().getTime() >= deadlineMs) throw fail('PACKAGE_PREPARE_TIMEOUT', 'Original preparation deadline expired during validation.');
    await exclusive(recordPath, async () => {
      let previous;
      try { previous = await parse(recordPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (previous && (previous.packageDigest !== packageDigest || !previous.preparationId
        || !['ready', 'rejected'].includes(previous.status) || previous.resourceRelease?.confirmed !== true)) throw fail('PACKAGE_PREPARATION_UNCONFIRMED', 'Prior preparation is invalid or has not confirmed resource release; reconcile it before retry.', { preparationId: previous.preparationId || null, deadline: previous.deadline || null });
      await atomicJson(recordPath, { status: 'preparing', packageDigest, preparationId, startedAt, deadline });
    });
    const observationBinding = { preparationId, packageDigest, environmentDigest: manifest.environment.digest, deadline };
    let preparationObservationContext = environments.capturePreparationObservationContext?.(observationBinding);
    const controller = new AbortController();
    let timer;
    let timedOut = false;
    let releaseConfirmed = false;
    const execution = Promise.resolve().then(async () => {
      try {
        if (controller.signal.aborted || now().getTime() >= deadlineMs) throw fail('PACKAGE_PREPARE_TIMEOUT', 'Original deadline expired before adapter start.');
        if (requirePreparationObservation && preparationObservationContext == null) {
          // A missing capability/context falls back only before any preparation
          // worker. This validation consumes the same original deadline.
          environment = await resolveEnvironment(manifest, deadline);
          if (!hasAdmittedExecutionBoundary(environment, manifest.target)) throw fail('EXECUTION_ISOLATION_UNAVAILABLE', 'Target execution boundary is no longer admitted.');
          requirePreparationObservation = false;
          preparationObservationContext = environments.capturePreparationObservationContext?.(observationBinding);
        } else if (requirePreparationObservation) {
          const latest = await readPreparationEnvironment(adapter, manifest.environment.id, deadline, true);
          if (!latest || canonicalJson(latest) !== canonicalJson(environment)) throw fail('PACKAGE_ENVIRONMENT_CHANGED', 'Expected preparation identity changed before adapter start.');
        }
        if (controller.signal.aborted || now().getTime() >= deadlineMs) throw fail('PACKAGE_PREPARE_TIMEOUT', 'Original deadline expired before adapter start.');
      } catch (error) {
        // Only this pre-adapter section knows that no worker was created.
        error.resourceRelease ||= { confirmed: true, reason: 'No preparation adapter was started.' };
        throw error;
      }
      return adapter.prepare({ preparationId, packageDigest, manifest, environment, testSpec, readBlob, signal: controller.signal, deadline,
        capturePreparationObservation: preparationObservationContext != null, ...(requirePreparationObservation ? { requirePreparationObservation: true } : {}) });
    });
    const deadlinePromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort(fail('PACKAGE_PREPARE_TIMEOUT', 'Preparation deadline exceeded.'));
        reject(fail('PACKAGE_PREPARE_TIMEOUT', 'Preparation did not finish before its deadline; resources remain quarantined until the adapter settles.', { preparationId, deadline, resourceRelease: { confirmed: false } }));
      }, Math.max(0, deadlineMs - now().getTime()));
    });
    // This race does not release the claim. Unknown side effects remain durable
    // and block retries, including after runtime restart.
    try {
      const result = await Promise.race([execution, deadlinePromise]);
      clearTimeout(timer);
      releaseConfirmed = result?.resourceRelease?.confirmed === true;
      if (controller.signal.aborted || now().getTime() >= Date.parse(deadline)) throw fail('PACKAGE_PREPARE_TIMEOUT', 'Late preparation cannot authorize submission.');
      if (result?.status !== 'ready' || result.resourceRelease?.confirmed !== true
        || result.packageDigest !== packageDigest || result.environmentDigest !== manifest.environment.digest) throw fail('PACKAGE_PREPARE_INVALID', 'Adapter did not return a matching, released, ready preparation.');
      assertContentDigest(result.preparedArtifactDigest, 'preparedArtifactDigest');
      const verifiedArtifact = await inspectWithin((options) => adapter.verifyPreparedArtifact({ manifest, environment, preparedArtifactDigest: result.preparedArtifactDigest, ...options }), Math.min(5000, Date.parse(deadline) - now().getTime()));
      if (verifiedArtifact?.valid !== true) throw fail('PACKAGE_PREPARED_ARTIFACT_CHANGED', 'Target preparation artifact is absent or changed.');
      let observationAccepted = false;
      if (preparationObservationContext != null && typeof environments.acceptPreparedObservation === 'function')
        observationAccepted = await environments.acceptPreparedObservation(preparationObservationContext, verifiedArtifact.preparationObservation);
      if (requirePreparationObservation && observationAccepted !== true) throw fail('PACKAGE_PREPARATION_OBSERVATION_INVALID', 'Deferred qualification requires its original bound, fresh and released preparation observation.');
      await validateWithin(packageDigest, deadline);
      if (now().getTime() >= Date.parse(deadline)) throw fail('PACKAGE_PREPARE_TIMEOUT', 'Preparation deadline expired during content revalidation.');
      if (controller.signal.aborted || now().getTime() >= Date.parse(deadline)) throw fail('PACKAGE_PREPARE_TIMEOUT', 'Admission cannot be issued after preparation deadline.');
      const issuedAt = now().toISOString();
      const admission = {
        format: EXECUTION_ADMISSION_FORMAT, validatorVersion: EXECUTION_VALIDATOR_VERSION,
        status: 'ready', packageDigest, environmentDigest: manifest.environment.digest,
        acceptanceDigest: manifest.acceptance.digest, adapter: manifest.adapter,
        target: manifest.target, build: manifest.build, preparationId,
        preparedArtifactDigest: result.preparedArtifactDigest, environmentSnapshot: structuredClone(environment), issuedAt,
        expiresAt: new Date(Date.parse(issuedAt) + admissionTtlMs).toISOString(),
      };
      const admissionId = jsonDigest(admission);
      await atomicJson(named('admissions', admissionId), admission);
      await recordPreparation(recordPath, preparationId, { status: 'ready', preparationId, packageDigest, admissionId, startedAt, deadline, resourceRelease: { confirmed: true } });
      if (now().getTime() >= Date.parse(deadline)) throw fail('PACKAGE_PREPARE_TIMEOUT', 'Late admission was discarded.');
      return { admissionId, ...admission };
    } catch (error) {
      if (controller.signal.aborted || now().getTime() >= deadlineMs) delete error.preparationDiagnostic;
      await recordPreparation(recordPath, preparationId, { status: releaseConfirmed || error.resourceRelease?.confirmed === true ? 'rejected' : 'quarantined', preparationId, packageDigest, startedAt, deadline, error: { code: error.code || 'PACKAGE_PREPARE_FAILED', message: error.message },
        resourceRelease: error.resourceRelease || { confirmed: releaseConfirmed },
        ...(error.preparationDiagnostic ? { preparationDiagnostic: structuredClone(error.preparationDiagnostic) } : {}) });
      throw error;
    } finally {
      clearTimeout(timer);
      if (timedOut) execution.then(result => result?.resourceRelease, error => error?.resourceRelease).then(release => {
        if (release?.confirmed !== true) return;
        return exclusive(recordPath, async () => {
          const original = await parse(recordPath);
          if (original.preparationId !== preparationId) return;
          await atomicJson(recordPath, { ...original, status: 'rejected', resourceRelease: structuredClone(release) });
        });
      }).catch(() => {});
    }
  };

  const reconcilePreparation = async (packageDigest, { timeoutMs = 5000, deadline = null } = {}) => {
    if (deadline != null && (!Number.isFinite(Date.parse(deadline)) || Date.parse(deadline) <= now().getTime()))
      throw fail('PACKAGE_INSPECTION_TIMEOUT', 'Original recovery inspection deadline has expired.');
    const recordPath = named('preparations', packageDigest);
    const record = await parse(recordPath);
    if (record.packageDigest !== packageDigest || typeof record.preparationId !== 'string'
      || !['preparing', 'quarantined', 'ready', 'rejected'].includes(record.status)) throw fail('PACKAGE_PREPARATION_INVALID', 'Preparation record is corrupt; do not assume resources are released.');
    if (['ready', 'rejected'].includes(record.status) && record.resourceRelease?.confirmed === true) return record;
    const manifest = validateExecutionManifest(await parse(named('manifests', packageDigest)));
    if (jsonDigest(manifest) !== packageDigest) throw fail('PACKAGE_MANIFEST_CHANGED', 'Manifest changed during recovery.');
    const adapter = adapterFor(manifest);
    if (typeof adapter.inspectPreparation !== 'function') throw fail('PACKAGE_PREPARATION_UNCONFIRMED', 'The owning adapter cannot authoritatively inspect preparation; keep the resource claim.', { preparationId: record.preparationId });
    const snapshot = await inspectWithin((options) => adapter.inspectPreparation({ preparationId: record.preparationId, packageDigest,
      environmentDigest: manifest.environment.digest, ...options,
      ...(deadline == null ? {} : { deadline: new Date(Math.min(Date.parse(options.deadline), Date.parse(deadline))).toISOString() }) }),
    Math.min(timeoutMs, deadline == null ? Infinity : Date.parse(deadline) - now().getTime()));
    if (snapshot?.preparationId !== record.preparationId || snapshot.resourceRelease?.confirmed !== true
      || !['not_started', 'completed', 'failed', 'cancelled'].includes(snapshot.status)) return { ...record, nextAction: 'Owning adapter must confirm that preparation resources have stopped.' };
    await recordPreparation(recordPath, record.preparationId, {
      ...record, status: 'rejected', resourceRelease: structuredClone(snapshot.resourceRelease),
      ...(snapshot.preparationDiagnostic ? { preparationDiagnostic: structuredClone(snapshot.preparationDiagnostic) } : {}),
      reconciledAt: now().toISOString(), error: snapshot.preparationDiagnostic
        ? { code: 'METAX_C500_BUILD_LOAD_FAILED', message: 'Original released candidate preparation rejected; no test was submitted.' }
        : record.error || { code: 'PACKAGE_PREPARATION_RECOVERED', message: 'Prior preparation was reconciled; explicit retry is required before submission.' },
    });
    return parse(recordPath);
  };

  const verifyAdmission = async (request) => {
    if (request.mode === RELEASED_REFERENCE_ANALYSIS_MODE) return verifyReferenceAnalysisAdmission(request);
    const { manifest, environment, testSpec } = await validate(request.packageDigest);
    let admission;
    try { admission = await parse(named('admissions', request.admissionId)); }
    catch (error) { if (error.code === 'ENOENT') throw fail('PACKAGE_NOT_ADMITTED', 'No trusted admission exists.'); throw error; }
    if (jsonDigest(admission) !== request.admissionId) throw fail('PACKAGE_ADMISSION_CHANGED', 'Trusted admission record changed.');
    assertAdmissionBinding({ request, manifest, admission, nowMs: now().getTime() });
    const preparation = await parse(named('preparations', request.packageDigest));
    if (preparation.status !== 'ready' || preparation.preparationId !== admission.preparationId
      || preparation.admissionId !== request.admissionId || preparation.resourceRelease?.confirmed !== true) throw fail('PACKAGE_NOT_ADMITTED', 'Admission preparation was superseded or is no longer ready.');
    const adapter = adapterFor(manifest);
    if (!hasAdmittedExecutionBoundary(environment, manifest.target)) throw fail('EXECUTION_ISOLATION_UNAVAILABLE', 'Target execution boundary is no longer admitted.');
    const artifact = await inspectWithin((options) => adapter.verifyPreparedArtifact({ manifest, environment, preparedArtifactDigest: admission.preparedArtifactDigest, ...options }), Math.min(5000, Date.parse(request.deadline) - now().getTime()));
    if (artifact?.valid !== true) throw fail('PACKAGE_PREPARED_ARTIFACT_CHANGED', 'Admitted preparation artifact changed.');
    assertAdmissionBinding({ request, manifest, admission, nowMs: now().getTime() });
    const latest = await parse(named('preparations', request.packageDigest));
    if (latest.status !== 'ready' || latest.admissionId !== request.admissionId) throw fail('PACKAGE_NOT_ADMITTED', 'Preparation changed during admission inspection.');
    return { manifest, environment, testSpec, admission };
  };
  // Historical evidence only. The trusted queue reader supplies the original
  // persisted Task; this port never resolves today's device or grants execution.
  const inspectRecordedExecution = async ({ task } = {}, { referenceAnalysis = false, deadline = null, verifyArtifact = true } = {}) => {
    const request = task?.payload, result = task?.result;
    const startedMs = Date.parse(task?.executionStartedAt), completedMs = Date.parse(task?.completedAt);
    if (!task?.taskId || !task.remoteTaskId || !['completed', 'failed'].includes(task.status)
      || task.resourceRelease?.confirmed !== true || task.dispatchClaim || task.cancelClaim
      || typeof task.executionStartedAt !== 'string' || typeof task.completedAt !== 'string'
      || !Number.isFinite(startedMs) || !Number.isFinite(completedMs) || completedMs < startedMs
      || !request || request.purpose !== (referenceAnalysis ? 'baseline' : 'candidate') || !result || result.status !== task.status
      || (referenceAnalysis && (task.status !== 'completed' || request.analysisOnly === true || result.publishable !== false
        || result.environment?.liveHardware !== true || result.simulated === true || result.environment?.simulated === true))) {
      throw fail('PACKAGE_RECORDED_EXECUTION_UNAVAILABLE', 'A released terminal Task with its original execution start and result is required.');
    }
    const { manifest, testSpec } = await inspectSource(request.packageDigest);
    let admission;
    try { admission = await parse(named('admissions', request.admissionId)); }
    catch (error) { if (error.code === 'ENOENT') throw fail('PACKAGE_NOT_ADMITTED', 'No trusted admission exists.'); throw error; }
    if (jsonDigest(admission) !== request.admissionId) throw fail('PACKAGE_ADMISSION_CHANGED', 'Trusted admission record changed.');
    const environment = admission.environmentSnapshot;
    if (!environment || environment.id !== manifest.environment.id || environment.digest !== manifest.environment.digest
      || canonicalJson(environment.target) !== canonicalJson(manifest.target)) {
      throw fail('PACKAGE_RECORDED_ENVIRONMENT_UNAVAILABLE', 'The original admission has no complete bound environment snapshot; historical records are not migrated.');
    }
    const issuedMs = Date.parse(admission.issuedAt);
    if (!Number.isFinite(issuedMs) || issuedMs > startedMs) throw fail('PACKAGE_RECORDED_EXECUTION_UNAVAILABLE', 'Original execution must follow its recorded admission.');
    // The original execution time/deadline are immutable inputs, not a new
    // admission window. Expired-at-execution and unknown starts remain rejected.
    assertAdmissionBinding({ request, manifest, admission, nowMs: startedMs });
    const evidence = result.experienceEvidence, binding = result.executionPackage;
    const same = (left, right) => canonicalJson(left ?? null) === canonicalJson(right ?? null);
    if (!same(request.matrix?.testSpec, testSpec) || !['target', 'build', 'adapter'].every(key => same(request[key], manifest[key]))) {
      throw fail('PACKAGE_RECORDED_EXECUTION_CONFLICT', 'Original execution target, adapter, build or frozen test specification differs from the package.');
    }
    if (request.preparedArtifactDigest !== admission.preparedArtifactDigest
      || !['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest', 'acceptanceDigest', 'workspaceId', 'target', 'build', 'adapter']
        .every(key => same(request[key], binding?.[key]))
      || (!referenceAnalysis && (evidence?.missionId !== request.missionId || evidence.candidateId !== request.candidate?.id
      || evidence.runId !== request.requestId || evidence.patchDigest !== request.candidate?.digest
      || !['packageDigest', 'environmentDigest', 'acceptanceDigest'].every(key => evidence[key] === request[key])
      || evidence.outcome !== (task.status === 'completed' ? 'passed' : 'failed')))
      || !result.environment || !same(result.environment.executionPackage, binding)) {
      throw fail('PACKAGE_RECORDED_EXECUTION_CONFLICT', 'Original Task payload, result and admission identities do not match.');
    }
    if (environment.observed && (!result.environment.targetProbe
      || !Object.entries(environment.observed).every(([key, value]) => Object.hasOwn(result.environment.targetProbe, key)
        && same(value, result.environment.targetProbe[key])))) {
      throw fail('PACKAGE_RECORDED_EXECUTION_CONFLICT', 'Original result probe differs from the protected environment observation.');
    }
    const files = manifest.layers.flatMap(layer => layer.files);
    for (const [field, entrypoint] of [['runPy', 'candidate'], ['oracleRunPy', 'acceptance']]) {
      const descriptor = files.find(file => file.path === manifest.entrypoints[entrypoint]);
      if (Object.hasOwn(request, field) && (typeof request[field] !== 'string' || contentDigest(request[field]) !== descriptor.digest)) {
        throw fail('PACKAGE_RECORDED_EXECUTION_CONFLICT', 'Recorded entrypoint differs from the immutable source.', { field });
      }
    }
    if (Object.hasOwn(request, 'implementationFiles')) {
      const implementationFiles = {};
      for (const descriptor of files.filter(file => !Object.values(manifest.entrypoints).includes(file.path))) {
        const bytes = await readBlob(descriptor.digest), text = bytes.toString('utf8');
        if (!Buffer.from(text, 'utf8').equals(bytes)) throw fail('PACKAGE_RECORDED_EXECUTION_CONFLICT', 'Recorded text dependency is not UTF-8.');
        implementationFiles[descriptor.path] = text;
      }
      if (!same(request.implementationFiles, implementationFiles)) throw fail('PACKAGE_RECORDED_EXECUTION_CONFLICT', 'Recorded dependency source differs from the package.');
    }
    const measured = result.measurementBinding;
    if (referenceAnalysis && (!measured || result.oracleDigest !== files.find(file => file.path === manifest.entrypoints.acceptance).digest
      || measured.binding?.semanticDigest !== manifest.acceptance.semanticDigest
      || measured.binding?.sourceRunId !== (request.candidate?.sourceRunId ?? null)
      || result.correctness?.passed !== true || result.correctness.coverage?.complete !== true
      || !Array.isArray(result.benchmark) || result.benchmark.length === 0))
      throw fail('PACKAGE_RECORDED_EXECUTION_CONFLICT', 'Reference analysis requires complete original correctness and measured source identity.');
    if (measured && (measured.candidateSourceDigest !== files.find(file => file.path === manifest.entrypoints.candidate).digest
      || measured.oracleDigest !== files.find(file => file.path === manifest.entrypoints.acceptance).digest
      || measured.binding?.candidateDigest !== request.candidate.digest || measured.binding.runId !== request.requestId
      || measured.binding.taskId !== task.remoteTaskId)) throw fail('PACKAGE_RECORDED_EXECUTION_CONFLICT', 'Measured source/backend identity differs from the original Task.');
    const preparationPath = named('preparations', request.packageDigest);
    const preparation = await parse(preparationPath);
    if (preparation.packageDigest !== request.packageDigest || preparation.status !== 'ready'
      || preparation.preparationId !== admission.preparationId || preparation.admissionId !== request.admissionId
      || preparation.resourceRelease?.confirmed !== true) throw fail('PACKAGE_NOT_ADMITTED', 'Original preparation is unavailable or superseded.');
    const adapter = adapterFor(manifest);
    if (!hasAdmittedExecutionBoundary(environment, manifest.target)) throw fail('EXECUTION_ISOLATION_UNAVAILABLE', 'Original environment had no admitted execution boundary.');
    if (verifyArtifact) {
      const artifact = await inspectWithin(options => adapter.verifyPreparedArtifact({ manifest, environment,
        preparedArtifactDigest: admission.preparedArtifactDigest, ...options }),
      Math.min(5000, inspectionTimeoutMs, deadline == null ? Infinity : Date.parse(deadline) - now().getTime()));
      if (artifact?.valid !== true) throw fail('PACKAGE_PREPARED_ARTIFACT_CHANGED', 'Recorded preparation artifact changed.');
    }
    const latest = await parse(preparationPath);
    if (!same(latest, preparation) || jsonDigest(await parse(named('admissions', request.admissionId))) !== request.admissionId) {
      throw fail('PACKAGE_NOT_ADMITTED', 'Original preparation/admission changed during record inspection.');
    }
    return { manifest, environment, testSpec, admission };
  };
  const verifyRecordedExecution = input => inspectRecordedExecution(input);

  // This is a trusted composition port, never an Agent DTO or expired-admission
  // retry. It issues a different, diagnostics-only authority and leaves the
  // original preparation, admission and durable source Task untouched.
  const referenceAnalysisIdentity = (request, sourceTask) => {
    const source = request?.analysisSource, original = sourceTask?.payload;
    const sourceDigest = jsonDigest(sourceTask), resultDigest = jsonDigest(sourceTask?.result);
    const requestId = 'analysis_' + jsonDigest({ mode: RELEASED_REFERENCE_ANALYSIS_MODE, sourceTaskId: sourceTask?.taskId }).slice(7);
    if (request?.mode !== RELEASED_REFERENCE_ANALYSIS_MODE || request.purpose !== 'analysis' || request.analysisOnly !== true
      || request.requestId !== requestId || source?.queueTaskId !== sourceTask?.taskId
      || source?.backendTaskId !== sourceTask?.remoteTaskId || source?.sourcePurpose !== 'baseline'
      || source?.sourceResultDigest !== resultDigest || source?.candidateSourceDigest !== sourceTask?.result?.measurementBinding?.candidateSourceDigest
      || original?.purpose !== 'baseline' || original.analysisOnly === true)
      throw fail('PACKAGE_ANALYSIS_SOURCE_CONFLICT', 'Diagnostic identity must bind one original released reference and its complete result.');
    for (const key of ['missionId', 'workspaceId', 'packageDigest', 'preparedArtifactDigest', 'environmentDigest', 'acceptanceDigest',
      'target', 'build', 'adapter', 'candidate', 'matrix', 'runPy', 'oracleRunPy', 'implementationFiles', 'semanticBinding']) {
      if (canonicalJson(request[key] ?? null) !== canonicalJson(original[key] ?? null))
        throw fail('PACKAGE_ANALYSIS_SOURCE_CONFLICT', 'Diagnostic request differs from the frozen reference.', { field: key });
    }
    return { sourceTaskDigest: sourceDigest, sourceResultDigest: resultDigest, requestId,
      sourceAdmissionId: original.admissionId, requestDigest: referenceAnalysisRequestDigest(request, original.admissionId) };
  };
  const inspectReferenceAnalysis = async (request, sourceTask, deadline) => {
    const retained = await inspectRecordedExecution({ task: sourceTask }, { referenceAnalysis: true, deadline, verifyArtifact: false });
    const diagnosticEnvironment = await inspectEnvironment(options => environments.resolve(retained.manifest.environment.id,
      { ...options, ...implementationOptions(retained.manifest.build) }), deadline);
    if (!hasAdmittedExecutionBoundary(diagnosticEnvironment, retained.manifest.target))
      throw fail('EXECUTION_ISOLATION_UNAVAILABLE', 'Current diagnostic environment has no admitted execution boundary.');
    const adapter = adapterFor(retained.manifest);
    const artifact = await inspectWithin(options => {
      if (typeof adapter.verifyReferenceAnalysisArtifact === 'function') return adapter.verifyReferenceAnalysisArtifact({ manifest: retained.manifest,
        sourceEnvironment: retained.environment, diagnosticEnvironment, preparedArtifactDigest: retained.admission.preparedArtifactDigest, ...options });
      assertEnvironmentBinding(retained.manifest, diagnosticEnvironment);
      return adapter.verifyPreparedArtifact({ manifest: retained.manifest, environment: diagnosticEnvironment,
        preparedArtifactDigest: retained.admission.preparedArtifactDigest, ...options });
    }, Math.min(5000, inspectionTimeoutMs, Date.parse(deadline) - now().getTime()));
    if (artifact?.valid !== true) throw fail('PACKAGE_PREPARED_ARTIFACT_CHANGED', 'Original prepared artifact is no longer valid.');
    if (typeof adapter.verifyReferenceAnalysisArtifact === 'function'
      && (artifact.sourceEnvironmentDigest !== retained.environment.digest || artifact.diagnosticEnvironmentDigest !== diagnosticEnvironment.digest))
      throw fail('PACKAGE_ENVIRONMENT_CHANGED', 'Diagnostic adapter did not verify both environment identities.');
    // Recheck protected storage after the asynchronous environment/artifact reads.
    const preparation = await parse(named('preparations', request.packageDigest));
    if (preparation.status !== 'ready' || preparation.packageDigest !== request.packageDigest
      || preparation.preparationId !== retained.admission.preparationId || preparation.admissionId !== sourceTask.payload.admissionId
      || preparation.resourceRelease?.confirmed !== true || jsonDigest(await parse(named('admissions', sourceTask.payload.admissionId))) !== sourceTask.payload.admissionId)
      throw fail('PACKAGE_NOT_ADMITTED', 'Original admission/preparation changed during diagnostic inspection.');
    if (now().getTime() >= Date.parse(deadline)) throw fail('PACKAGE_ADMISSION_EXPIRED', 'Diagnostic deadline expired during inspection.');
    return { ...retained, diagnosticEnvironment, runnerDigests: artifact.runnerDigests || null };
  };
  const verifyReferenceAnalysisAdmission = async request => {
    const admission = await parse(named('admissions', request.admissionId));
    if (jsonDigest(admission) !== request.admissionId) throw fail('PACKAGE_ADMISSION_CHANGED', 'Trusted diagnostic admission changed.');
    const scope = admission.analysisScope;
    if (scope?.mode !== RELEASED_REFERENCE_ANALYSIS_MODE) throw fail('PACKAGE_ANALYSIS_SCOPE_CONFLICT', 'A distinct diagnostic admission is required.');
    const sourceTask = JSON.parse(await readBlob(scope.sourceTaskDigest));
    const identity = referenceAnalysisIdentity(request, sourceTask);
    if (Object.entries(identity).some(([key, value]) => scope[key] !== value))
      throw fail('PACKAGE_ANALYSIS_SCOPE_CONFLICT', 'Diagnostic admission does not match its original reference.');
    const manifest = (await inspectSource(request.packageDigest)).manifest;
    assertAdmissionBinding({ request, manifest, admission, nowMs: now().getTime() });
    const verified = await inspectReferenceAnalysis(request, sourceTask, request.deadline);
    if (canonicalJson(verified.diagnosticEnvironment) !== canonicalJson(admission.diagnosticEnvironmentSnapshot)
      || canonicalJson(verified.environment) !== canonicalJson(admission.environmentSnapshot)
      || canonicalJson(verified.runnerDigests) !== canonicalJson(scope.runnerDigests))
      throw fail('PACKAGE_ENVIRONMENT_CHANGED', 'The current diagnostic environment differs from its own admission.');
    assertAdmissionBinding({ request, manifest: verified.manifest, admission, nowMs: now().getTime() });
    return { ...verified, admission };
  };
  const prepareReferenceAnalysis = async ({ request, sourceTask } = {}) => {
    const identity = referenceAnalysisIdentity(request, sourceTask);
    if (request.admissionId !== identity.sourceAdmissionId)
      throw fail('PACKAGE_ANALYSIS_SOURCE_CONFLICT', 'Diagnostic preparation must name the unchanged original admission.');
    const recordPath = named('reference-analysis', jsonDigest({ mode: RELEASED_REFERENCE_ANALYSIS_MODE, sourceTaskId: sourceTask.taskId }));
    return exclusive(recordPath, async () => {
      let record;
      try { record = await parse(recordPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (record) {
        if (record.mode !== RELEASED_REFERENCE_ANALYSIS_MODE || Object.entries(identity).some(([key, value]) => record[key] !== value))
          throw fail('PACKAGE_ANALYSIS_SCOPE_CONFLICT', 'One reference already has a different bound diagnostic request.');
        if (Date.parse(record.deadline) > Date.parse(request.deadline) || now().getTime() >= Date.parse(record.deadline))
          throw fail('PACKAGE_ADMISSION_EXPIRED', 'The original diagnostic allowance cannot be renewed.');
      } else {
        const issuedAt = now().toISOString(), deadlineMs = Date.parse(request.deadline), issuedMs = Date.parse(issuedAt);
        if (!Number.isFinite(deadlineMs) || deadlineMs <= issuedMs || deadlineMs - issuedMs > 180000
          || !Number.isFinite(request.limits?.timeoutSeconds) || request.limits.timeoutSeconds <= 0 || request.limits.timeoutSeconds > 180)
          throw fail('TEST_DEADLINE_INVALID', 'Reference analysis has one finite allowance of at most 180 seconds.');
        const sourceTaskDigest = await storeBlob(Buffer.from(canonicalJson(sourceTask)));
        record = { mode: RELEASED_REFERENCE_ANALYSIS_MODE, ...identity, sourceTaskDigest,
          issuedAt, deadline: request.deadline, timeoutSeconds: request.limits.timeoutSeconds };
        // Claim the deadline before any current environment inspection. A failed
        // inspection or process restart cannot create a later allowance.
        await atomicJson(recordPath, record);
      }
      if (record.admissionId) {
        const bound = { ...request, admissionId: record.admissionId, deadline: record.deadline,
          limits: { ...request.limits, timeoutSeconds: record.timeoutSeconds } };
        const verified = await verifyReferenceAnalysisAdmission(bound);
        return { admissionId: record.admissionId, preparedArtifactDigest: verified.admission.preparedArtifactDigest,
          deadline: record.deadline, timeoutSeconds: record.timeoutSeconds };
      }
      const verified = await inspectReferenceAnalysis(request, sourceTask, record.deadline);
      const admission = { ...verified.admission, issuedAt: record.issuedAt, expiresAt: record.deadline,
        diagnosticEnvironmentSnapshot: structuredClone(verified.diagnosticEnvironment), analysisScope: {
          mode: RELEASED_REFERENCE_ANALYSIS_MODE, purpose: 'analysis', ...identity,
          sourceTaskId: sourceTask.taskId, sourceBackendTaskId: sourceTask.remoteTaskId,
          diagnosticEnvironmentDigest: verified.diagnosticEnvironment.digest, runnerDigests: verified.runnerDigests,
          deadline: record.deadline, timeoutSeconds: record.timeoutSeconds,
        } };
      const admissionId = jsonDigest(admission);
      const bound = { ...request, admissionId, deadline: record.deadline, limits: { ...request.limits, timeoutSeconds: record.timeoutSeconds } };
      assertAdmissionBinding({ request: bound, manifest: verified.manifest, admission, nowMs: now().getTime() });
      await atomicJson(named('admissions', admissionId), admission);
      await atomicJson(recordPath, { ...record, admissionId });
      if (now().getTime() >= Date.parse(record.deadline)) throw fail('PACKAGE_ADMISSION_EXPIRED', 'Diagnostic admission completed after its deadline.');
      return { admissionId, preparedArtifactDigest: admission.preparedArtifactDigest, deadline: record.deadline, timeoutSeconds: record.timeoutSeconds };
    });
  };
  return Object.freeze({ assemble, validate, inspectSource, prepare, reconcilePreparation, verifyAdmission, verifyRecordedExecution, prepareReferenceAnalysis, readBlob });
};
