import { appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { completeCorrectness } from '../../client-runtime/correctness-coverage.mjs';

const taskDir = process.env.OPERATOR_LOCAL_C500_TASK_DIR;
const resultPath = process.env.OPERATOR_LOCAL_C500_RESULT_JSON;
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

await appendFile(path.join(taskDir, 'runner-launches.log'), `${process.pid}\n`, 'utf8');
await wait(250);
await writeFile(path.join(taskDir, 'runner-status.json'), `${JSON.stringify({ progress: 60, stage: 'benchmark', message: 'Correctness passed; benchmark running.' })}\n`, 'utf8');
await wait(450);
await writeFile(resultPath, `${JSON.stringify({
  // Mirrors the real runner's record shape. This process double stands in for
  // tools/local-c500-runner.py, so a fixture that omitted the coverage manifest
  // would teach a shape the Accept Gate no longer accepts.
  benchmark: [{ environment: 'C550', metric: 'latency_p50', profile: 'primary', value: 10, unit: 'us', correctness: completeCorrectness(1) }],
  tracer: { status: 'unavailable' },
  profiler: { status: 'unavailable' },
  environment: { source: 'local-c500', liveHardware: true },
})}\n`, 'utf8');
