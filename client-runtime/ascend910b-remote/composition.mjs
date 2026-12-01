import { assertDeploymentGuard } from './deployment-boundary.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createExecutionPackageStore } from '../execution-package-store.mjs';
import { createAcceleratorEnvironmentResolver, createAcceleratorPackageAdapter, probeAcceleratorRuntime } from '../accelerator-package-adapter.mjs';
import { contentDigest } from '../execution-package-contract.mjs';
import { ASCEND, fail } from './protocol.mjs';
import { createAscend910bWorker } from './worker.mjs';
import { createFixedBaselineBoundary } from './fixed-baseline-boundary.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Dedicated remote process only: local-c500-service-client snapshots its config
// at import. Never import or reconfigure that singleton inside the local Runtime.
export const createAscend910bWorkerComposition = async ({ deploymentGuard } = {}) => {
  assertDeploymentGuard(deploymentGuard);
  const { config, paths } = await deploymentGuard.assert({ execution: true, purpose: 'transport' });
  const { workerId, controllerId } = config;
  if (repositoryRoot !== paths.source) throw fail('ASCEND_DEPLOYMENT_SOURCE_MISMATCH', 'Worker code must be the exact inspected project source path.');
  if (process.platform !== 'linux' || process.env.OPERATOR_TEST_BACKEND !== ASCEND.id
    || ['OPERATOR_LOCAL_C500_COMMAND', 'OPERATOR_LOCAL_C500_MOCK', 'OPERATOR_LOCAL_C500_SIMULATION', 'OPERATOR_LOCAL_CPU']
      .some(key => process.env[key] && process.env[key] !== '0')) {
    throw fail('ASCEND_REMOTE_HOST_CONFIG_INVALID', 'Worker requires Linux, local-ascend910b, and the unmodified dedicated execution path.');
  }
  if (path.resolve(process.env.OPERATOR_LOCAL_C500_DIR || '.') !== paths.tasks) throw fail('ASCEND_REMOTE_ROOT_MISMATCH', 'Task root must be bound before importing the backend.');
  const environments = createAcceleratorEnvironmentResolver({ backendId: ASCEND.id, probeOptions: { rootDir: repositoryRoot, timeoutMs: 30000 }, probe: async options => { await deploymentGuard.assert({ execution: true, purpose: 'qualification' }); return probeAcceleratorRuntime(options); } });
  const packageRoot = paths.packages;
  const adapter = createAcceleratorPackageAdapter({ backendId: ASCEND.id, rootDir: path.join(packageRoot, 'adapter') });
  const packages = createExecutionPackageStore({ rootDir: path.join(packageRoot, 'store'), environments,
    adapters: { [ASCEND.adapter.id]: adapter }, inspectionTimeoutMs: 30000 });
  // Same immutable package -> supervised runner boundary as local-server. No
  // caller-supplied filesystem paths are accepted, and bytes remain UTF-8 exact.
  const packageResolver = async request => {
    await deploymentGuard.assert({ execution: true });
    const verified = await packages.verifyAdmission(request);
    const artifact = await adapter.verifyPreparedArtifact({ manifest: verified.manifest, environment: verified.environment,
      preparedArtifactDigest: verified.admission.preparedArtifactDigest });
    if (artifact?.valid !== true || !artifact.root) throw fail('PACKAGE_PREPARED_ARTIFACT_CHANGED', 'Prepared Ascend package changed or is unavailable.');
    const files = Object.create(null);
    for (const layer of verified.manifest.layers) for (const file of layer.files) {
      const bytes = await readFile(path.join(artifact.root, ...file.path.split('/')));
      if (contentDigest(bytes) !== file.digest) throw fail('PACKAGE_CONTENT_CHANGED', 'Prepared file changed while materializing the runner input.');
      const source = bytes.toString('utf8');
      if (!Buffer.from(source, 'utf8').equals(bytes)) throw fail('PACKAGE_FILE_ENCODING_INVALID', 'Ascend source files must contain exact UTF-8 text.');
      files[file.path] = source;
    }
    const candidate = verified.manifest.entrypoints.candidate, oracle = verified.manifest.entrypoints.acceptance;
    return { runPy: files[candidate], oracleRunPy: files[oracle],
      implementationFiles: Object.fromEntries(Object.entries(files).filter(([name]) => name !== candidate && name !== oracle)),
      packageDigest: request.packageDigest, admissionId: request.admissionId };
  };
  const { createLocalC500ServiceClient, localC500Config } = await import('../local-c500-service-client.mjs');
  if (localC500Config.kind !== ASCEND.id || localC500Config.taskRoot !== paths.tasks) {
    throw fail('ASCEND_REMOTE_BACKEND_ALREADY_CONFIGURED', 'Execution backend was imported with another configuration; use a separate worker process.');
  }
  const fileBoundary = await createFixedBaselineBoundary({ config, paths, configDigest:deploymentGuard.configDigest, inspectionDigest:deploymentGuard.inspectionDigest });
  const backend = createLocalC500ServiceClient({ packageResolver, fileBoundary, inspectEnvironmentFailure: () => environments.inspectFailure() });
  return createAscend910bWorker({ workerId, controllerId, packages, backend, environments, deploymentGuard });
};
