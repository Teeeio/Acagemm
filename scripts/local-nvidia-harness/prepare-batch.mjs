import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { prepareBatch } from './batch-plan.mjs';

// One explicit JSON request avoids fragile shell escaping and hidden defaults.
const request = JSON.parse(await readFile(path.resolve(process.argv[2]), 'utf8'));
const batch = await prepareBatch(request);
console.log(JSON.stringify({ batchId: batch.batchId, items: batch.items.length, rootDir: batch.rootDir, status: 'prepared_not_run' }));
