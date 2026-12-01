// Read-only adapter for the frozen experiment's actual production queue port.
import path from 'node:path';
import { inspectIndependentExperiment } from '../../client-runtime/experiment-storage.mjs';
import { createOperatorTestQueue } from '../../client-runtime/operator-test-queue.mjs';

export async function readRetirementQueueScope({ experimentRoot, manifestDigest }) {
  const experiment = await inspectIndependentExperiment({ rootDir: experimentRoot, manifestDigest });
  const runtimeDir = path.resolve(experiment.environment.OPERATOR_RUNTIME_DIR);
  const dataDir = path.resolve(experiment.environment.OPERATOR_DATA_DIR);
  if (runtimeDir !== path.join(experiment.rootDir, 'runtime') || dataDir !== path.join(experiment.rootDir, 'data')) {
    throw Object.assign(new Error('The frozen experiment storage identity changed.'), { code: 'RETIREMENT_QUEUE_SCOPE_CONFLICT' });
  }
  const queue = createOperatorTestQueue({ filePath: path.join(runtimeDir, 'operator-test-queue.jsonl') });
  return Object.freeze({ experimentId: experiment.manifest.experimentId, manifestDigest: experiment.manifestDigest,
    runtimeDir, dataDir, queuePath: queue.path, legacyMigrationEnabled: false,
    readQueueTasks: () => queue.readTasks() });
}
