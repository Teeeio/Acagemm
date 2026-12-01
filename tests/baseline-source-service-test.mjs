import assert from 'node:assert/strict';
import { createBaselineSourceService } from '../client-runtime/application/baseline-source-service.mjs';
const service = createBaselineSourceService({ isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, selectResearchBaselineSource: () => null, buildSemanticBaselineSource: () => ({ kind: 'semantic' }), inferAuthoritativeBaselineSource: () => ({ kind: 'authoritative' }), isSemanticBaselineSource: (s) => s.kind === 'semantic' });
assert.equal(service.select({ state: {}, mission: {} }).source.kind, 'authoritative');
assert.equal(service.select({ state: {}, mission: {} }).source.performanceBaselinePolicy, 'open-source-first-v2');
const specified = { repository: 'user/library', commit: 'fixed', path: 'baseline.py' };
assert.deepEqual(service.select({ state: {}, mission: { baseline: { source: specified } } }).source, specified,
  'An explicit user comparator must not be replaced or relabelled.');
const frozen = { authority: 'agent-semantic', repository: 'mission-semantic-baseline', commit: 'old', path: 'run.py' };
assert.deepEqual(service.select({ state: { baseline: { source: frozen } }, mission: {} }).source, frozen,
  'Retained source bytes and their policy remain under the original identity.');
assert.equal(service.select({ state: {}, mission: { sourceFiles: [{ path: 'reference.py', role: 'oracle' }] } }).source.performanceBaselinePolicy, undefined);
console.log('[baseline-source-service] source selection contract passed');
