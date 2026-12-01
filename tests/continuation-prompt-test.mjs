import assert from 'node:assert/strict';
import { buildCandidateGenerationPrompt } from '../client-runtime/candidate-generation/prompt.mjs';
import { contentDigest } from '../client-runtime/execution-package-contract.mjs';

// Pure rendering only: no Runtime, Provider, filesystem fixture, model or test backend.
const digest = value => contentDigest(value);
const sourceRunId = 'run-previous', runId = 'run-current';
const previousPatch = digest('previous candidate'), startPatch = digest('restored source');
const roundFacts = {
  schemaVersion: 'operator-studio.round-facts/v1',
  target: { missionId: 'mission-delta', projectId: 'project-delta', roundId: 'mission-delta:round:2' },
  previous: { runId: sourceRunId, roundId: 'mission-delta:round:1', candidateDigest: previousPatch },
  candidate: { id: 'previous-candidate', digest: previousPatch, sourceRunId, change: '修复尾部掩码' },
  correctness: { status: 'passed', cases: ['mixed', 'cancellation', 'single', 'non-power-of-two'].map(id => ({ id, passed: true })) },
  benchmark: { profiles: [{ profile: 'primary', value: 72.5, unit: 'us' }, { profile: 'compact', value: 19.2, unit: 'us' }],
    crossRunComparability: 'unknown' },
  diagnostics: { status: 'skipped', reason: 'cpu_backend', usableForOptimization: false },
  decision: { outcome: 'rejected', reason: 'comparison_unknown' },
  rollback: { status: 'completed', targetPatchDigest: startPatch },
  currentBest: { candidateId: 'retained-best', status: 'active' },
};
const planningContext = {
  contractVersion: 'operator-studio.iteration-planning/v2', required: true,
  runId, missionId: 'mission-delta', projectId: 'project-delta', roundId: roundFacts.target.roundId,
  semanticDigest: digest('frozen semantics'), catalogDigest: digest('current catalog'),
  requiredFactIds: ['current-oracle-identity'],
  facts: [{ id: 'current-oracle-identity', role: 'source_identity', value: digest('independent oracle') }],
  priorAttempts: [{ sourceRunId, candidateDigest: previousPatch }],
  experimentStart: { mode: 'controlled', patchDigest: startPatch,
    sourceObservation: { status: 'observed', sourceSetDigest: digest('starting source set'),
      files: [{ path: 'run.py', sourceDigest: digest('starting run.py bytes') }] },
    parent: { status: 'measured', binding: { sourceRunId: 'run-restored-parent', candidateDigest: startPatch } } },
  knowledgeCatalog: { dispositionRequired: true, items: [{ id: 'knowledge-tail', version: 3, useAs: 'suggestion' }] },
};
const tools = {
  schemaVersion: 'operator-studio.agent-tools/v1', runId,
  missionId: planningContext.missionId, projectId: planningContext.projectId, roundId: planningContext.roundId,
  semanticDigest: planningContext.semanticDigest, contextDigest: digest('current tool context'),
  methodDigest: digest('current method'), deadlineAt: '2026-10-29T22:10:00.000Z',
};
const oracle = 'def run(inputs):\n    # FULL_ORACLE_ONLY_ON_FIRST_PROMPT\n    return [left + right for left, right in zip(*inputs)]';
const experienceInstruction = '本轮冻结知识：knowledge-tail@3。向量化时保留尾部掩码；这是建议，不是当前目标的测量证据。';
const advisoryInstruction = '本轮处理反馈：上一候选已拒绝并回滚，跨轮性能可比性仍未知。';
const input = {
  mission: { id: planningContext.missionId, projectId: planningContext.projectId, goal: '降低延迟并保持语义',
    hardware: ['cpu-e2e'], metric: 'latency_p50', implementation: null, operatorProfile: null,
    semanticSnapshot: { snapshotId: 'frozen-semantic-snapshot', status: 'frozen', digest: planningContext.semanticDigest,
      semanticContract: { purpose: 'FULL_STATIC_SEMANTIC_BODY_ONLY_ON_FIRST_PROMPT' } }, iterationContext: roundFacts },
  goal: '依据前轮结果进行下一次受控修改', workspace: 'C:/workspace/mission-delta',
  baseline: { status: 'complete', oracleRunPy: oracle, evidence: { value: 80, unit: 'us', environment: 'cpu-e2e' } },
  testMatrix: { environments: ['cpu-e2e'] }, workspaceInventory: ['kernel.py', 'run.py'],
  workspaceChangedFiles: ['kernel.py', 'run.py'],
  adoptionBase: { workspaceHead: 'workspace-head-current', stableDigest: startPatch, repositoryHead: 'repository-head-current' },
  experienceInstruction, advisoryInstruction, planningContext,
  boundaryInstruction: '当前受控边界：仅允许活动 Workspace；测试归产品串行队列。',
};
const continuation = { sessionId: 'session-established', sourceRunId,
  currentBest: { candidateId: 'retained-best', candidateDigest: digest('retained best'), status: 'active',
    liveHardware: true, identity: { sourceRunId: 'run-best', manifestDigest: digest('retained manifest') } } };
const before = structuredClone({ input, tools, continuation });
const full = buildCandidateGenerationPrompt({ ...input, candidateTools: tools });
const delta = buildCandidateGenerationPrompt({ ...input, candidateTools: tools, continuation });

assert.equal(buildCandidateGenerationPrompt({ ...input, candidateTools: tools, continuation: null }), full,
  'No continuation must preserve the exact full renderer output.');
assert.ok(!full.startsWith('HOST ITERATION CONTINUATION'));
assert.equal(delta.split('\n')[0], 'HOST ITERATION CONTINUATION (delta/v1)');
for (const staticBody of [oracle, 'FULL_STATIC_SEMANTIC_BODY_ONLY_ON_FIRST_PROMPT']) {
  assert.ok(full.includes(staticBody), 'Initial prompt supplies the complete immutable contract.');
  assert.ok(!delta.includes(staticBody), 'Continuation must not repeat the immutable full body.');
}
assert.ok(!delta.includes('Iteration plan format constraints (JSON):'));
assert.ok(Buffer.byteLength(delta, 'utf8') < Buffer.byteLength(full, 'utf8'), 'Same inputs must produce a smaller continuation payload.');

// The feedback block is the exact full JSON used by the existing memory-use audit.
const feedback = delta.match(/----- BEGIN MISSION ITERATION CONTEXT -----\n([\s\S]*?)\n----- END MISSION ITERATION CONTEXT -----/);
assert.ok(feedback, 'Continuation retains the mandatory feedback channel.');
assert.equal(feedback[1], JSON.stringify(roundFacts, null, 2));
for (const text of [experienceInstruction, advisoryInstruction, input.goal, input.workspace, input.boundaryInstruction,
  JSON.stringify(planningContext, null, 2), JSON.stringify(tools), planningContext.semanticDigest,
  'session-established', sourceRunId, startPatch, planningContext.experimentStart.sourceObservation.sourceSetDigest,
  planningContext.experimentStart.sourceObservation.files[0].sourceDigest, continuation.currentBest.candidateDigest, 'run-best',
  input.adoptionBase.workspaceHead, input.adoptionBase.repositoryHead, 'kernel.py', 'run.py']) {
  assert.ok(delta.includes(text), `Continuation omits a current dynamic input: ${text}`);
}
assert.ok(delta.includes(JSON.stringify(input.workspaceChangedFiles)), 'Final files include inherited edits from the captured start.');
assert.match(delta, /complete final Workspace Diff relative to Git HEAD/);
assert.match(delta, /includ(?:e|ing) inherited changes/);
assert.match(delta, /controlled/);
assert.match(delta, /knowledgeUse/);
assert.match(delta, /knowledgeNotUsed/);
assert.match(delta, /mcp__operator__read_context/);
assert.match(delta, /mcp__operator__check_candidate/);
assert.match(delta, /mcp__operator__submit_candidate/);
assert.ok(!delta.includes('mcp__operator__request_analysis'), 'No stale analysis capability may survive when absent now.');
assert.equal(Buffer.from(delta, 'utf8').toString('utf8'), delta);
assert.ok(Buffer.byteLength(experienceInstruction, 'utf8') > experienceInstruction.length, 'The fixture actually exercises Chinese UTF-8.');

// A resumed provider without candidate tools still needs its current catalog and final JSON contract.
const codexFull = buildCandidateGenerationPrompt(input);
const codexDelta = buildCandidateGenerationPrompt({ ...input, continuation });
assert.match(codexFull, /Iteration plan format constraints \(JSON\)/);
assert.ok(!codexDelta.includes('Iteration plan format constraints (JSON):'));
assert.ok(!codexDelta.includes(oracle));
assert.ok(codexDelta.includes(JSON.stringify(planningContext, null, 2)));
assert.match(codexDelta, /Return one JSON object/);
assert.ok(!codexDelta.includes('mcp__operator__submit_candidate'), 'A no-MCP provider must not be sent a nonexistent submission tool.');
assert.ok(Buffer.byteLength(codexDelta, 'utf8') < Buffer.byteLength(codexFull, 'utf8'));

// An empty current catalog cannot inherit the previous prompt's usable facts.
const emptyCatalog = { ...planningContext, facts: [], requiredFactIds: [], catalogDigest: digest('empty current catalog') };
const withoutFacts = buildCandidateGenerationPrompt({ ...input, planningContext: emptyCatalog, continuation });
assert.ok(withoutFacts.includes(JSON.stringify(emptyCatalog, null, 2)));
assert.ok(!withoutFacts.includes('current-oracle-identity'));
assert.ok(!withoutFacts.includes(planningContext.catalogDigest));
assert.match(withoutFacts, /evidenceRefs:\[\]/);

const generateOnly = buildCandidateGenerationPrompt({ ...input,
  mission: { ...input.mission, executionMode: 'generate-only' }, candidateTools: tools, continuation });
assert.match(generateOnly, /generate-only/);
assert.match(generateOnly, /without running tests|do not run tests/);
assert.match(generateOnly, /untested/);

const withAnalysis = buildCandidateGenerationPrompt({ ...input, candidateTools: { ...tools, analysisEnabled: true }, continuation });
assert.match(withAnalysis, /mcp__operator__request_analysis/);
assert.match(withAnalysis, /sourceTaskId/);
const metadataOnly = buildCandidateGenerationPrompt({ ...input, candidateTools: tools,
  continuation: { ...continuation, metadataOnly: true } });
assert.match(metadataOnly, /METADATA-ONLY|metadata.only/i);
assert.match(metadataOnly, /No source edits|Do not edit|no source|read-only/i);
assert.ok(!metadataOnly.includes('replace exactly one finite numeric token'), 'Read-only repair cannot request a new controlled source edit.');
assert.deepEqual({ input, tools, continuation }, before,
  'Rendering cannot rewrite metadata-repair catalogs, experiment parent, knowledge decisions or source/best identities.');
assert.equal(planningContext.experimentStart.patchDigest, startPatch);
assert.notEqual(planningContext.experimentStart.patchDigest, continuation.currentBest.candidateDigest,
  'The supplied controlled parent is distinct from retained best in this fixture.');
console.log('[continuation-prompt] pure full/delta, exact feedback/knowledge, current source/tool identity, provider contracts, UTF-8 and immutable controlled context passed');
console.log(JSON.stringify({ sameInputBytes: { full: Buffer.byteLength(full), delta: Buffer.byteLength(delta),
  codexFull: Buffer.byteLength(codexFull), codexDelta: Buffer.byteLength(codexDelta) } }));
