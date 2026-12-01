import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createAgentRuntime } from '../client-runtime/agent-runtime.mjs';
import { createCommandJournal } from '../client-runtime/command-journal.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { createReferencePreparationService } from '../client-runtime/application/reference-preparation-service.mjs';
import { createReferencePreparationRoutes } from '../client-runtime/server/reference-preparation-routes.mjs';
import { readJson } from '../client-runtime/server/http.mjs';
import { freezeSemanticSnapshot, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { buildReferencePreparationSource, REFERENCE_PREPARATION_SCHEMA, REFERENCE_PREPARATION_BUDGET_MS } from '../client-runtime/reference-preparation.mjs';

// Immutable bytes copied from the retained LayerNorm failure, without executing
// Python or importing its modules. No test reads the user's live directory.
const retainedRunPy = "\"\"\"LayerNorm semantic baseline for Operator Studio Mission MIS_MVP5PRJ8.\n\nAuthority: this file is materialized from the frozen Mission semantics\n(semantic fallback; no upstream source, correctness claim or performance\nclaim is made).  It is the *baseline* implementation only - it is not an\noptimized candidate.\n\nSemantics (last-dimension LayerNorm with biased variance):\n\n    y = (x - mean(x, -1)) / sqrt(var(x, -1) + 1e-5) * weight + bias\n\nwith ``var`` being the biased (population, ``unbiased=False``) variance along\nthe last dimension.  ``M == 0`` yields an empty tensor of shape ``(0, N)``.\nInputs are never modified and the output keeps the input dtype.\n\"\"\"\n\nfrom __future__ import annotations\n\nimport torch\nimport torch.nn.functional as F\n\nEPS = 1e-5\n\n# Target hardware is nvidia-gpu; tensors are materialized on CUDA when it is\n# available so the baseline measures the same device as the candidate.\n_DEVICE = torch.device(\"cuda\") if torch.cuda.is_available() else torch.device(\"cpu\")\n\n\n# ---------------------------------------------------------------------------\n# Input construction\n# ---------------------------------------------------------------------------\n\n\ndef _make_inputs(m: int, n: int, seed: int) -> dict:\n    \"\"\"Build one deterministic ``{x, weight, bias}`` input mapping.\"\"\"\n    gen = torch.Generator(device=_DEVICE)\n    gen.manual_seed(int(seed))\n    x = torch.randn((m, n), generator=gen, dtype=torch.float32, device=_DEVICE)\n    weight = torch.randn((n,), generator=gen, dtype=torch.float32, device=_DEVICE)\n    bias = torch.randn((n,), generator=gen, dtype=torch.float32, device=_DEVICE)\n    return {\"x\": x, \"weight\": weight, \"bias\": bias}\n\n\ndef get_inputs() -> dict:\n    \"\"\"Default (compatibility) input mapping.\"\"\"\n    return _make_inputs(64, 256, 0)\n\n\n# ---------------------------------------------------------------------------\n# Correctness cases\n# ---------------------------------------------------------------------------\n\n# (name, category, M, N, seed) - fixed seeds make generation deterministic.\n_CASES: tuple = (\n    # --- minimal -----------------------------------------------------------\n    (\"minimal-1x1\", \"minimal\", 1, 1, 1001),\n    (\"minimal-1x8\", \"minimal\", 1, 8, 1002),\n    (\"minimal-2x4\", \"minimal\", 2, 4, 1003),\n    (\"minimal-4x1\", \"minimal\", 4, 1, 1004),\n    (\"minimal-empty-M0-N16\", \"minimal\", 0, 16, 1005),\n    # --- representative ----------------------------------------------------\n    (\"representative-32x128\", \"representative\", 32, 128, 2001),\n    (\"representative-64x256\", \"representative\", 64, 256, 2002),\n    (\"representative-128x512\", \"representative\", 128, 512, 2003),\n    (\"representative-256x1024\", \"representative\", 256, 1024, 2004),\n    (\"representative-512x768\", \"representative\", 512, 768, 2005),\n    # --- boundary ----------------------------------------------------------\n    (\"boundary-1x4096\", \"boundary\", 1, 4096, 3001),\n    (\"boundary-4096x1\", \"boundary\", 4096, 1, 3002),\n    (\"boundary-1x1023\", \"boundary\", 1, 1023, 3003),\n    (\"boundary-7x1025\", \"boundary\", 7, 1025, 3004),\n    (\"boundary-1024x128\", \"boundary\", 1024, 128, 3005),\n    (\"boundary-2x2048\", \"boundary\", 2, 2048, 3006),\n    # --- ragged ------------------------------------------------------------\n    (\"ragged-3x5\", \"ragged\", 3, 5, 4001),\n    (\"ragged-17x33\", \"ragged\", 17, 33, 4002),\n    (\"ragged-65x129\", \"ragged\", 65, 129, 4003),\n    (\"ragged-100x37\", \"ragged\", 100, 37, 4004),\n    (\"ragged-501x97\", \"ragged\", 501, 97, 4005),\n    (\"ragged-13x257\", \"ragged\", 13, 257, 4006),\n    (\"ragged-999x13\", \"ragged\", 999, 13, 4007),\n    (\"ragged-256x3\", \"ragged\", 256, 3, 4008),\n)\n\n\ndef get_test_cases() -> list:\n    \"\"\"Return exactly 24 named correctness cases across all required categories.\"\"\"\n    return [\n        {\"name\": name, \"category\": category, \"inputs\": _make_inputs(m, n, seed)}\n        for name, category, m, n, seed in _CASES\n    ]\n\n\n# ---------------------------------------------------------------------------\n# Benchmark profiles (the first profile, \"large\", is the Accept Gate metric)\n# ---------------------------------------------------------------------------\n\n_BENCHMARKS: tuple = (\n    (\"large\", 4096, 4096, 9001),\n    (\"primary\", 2048, 2048, 9002),\n    (\"small\", 256, 512, 9003),\n)\n\n\ndef get_benchmark_inputs() -> list:\n    \"\"\"Named benchmark profiles; ``large`` is first and drives the Accept Gate.\"\"\"\n    return [\n        {\"name\": name, \"inputs\": _make_inputs(m, n, seed)}\n        for name, m, n, seed in _BENCHMARKS\n    ]\n\n\n# ---------------------------------------------------------------------------\n# Implementation under test / oracle\n# ---------------------------------------------------------------------------\n\n\ndef run(inputs: dict) -> torch.Tensor:\n    \"\"\"Baseline implementation: PyTorch eager fused LayerNorm.\"\"\"\n    x = inputs[\"x\"]\n    weight = inputs[\"weight\"]\n    bias = inputs[\"bias\"]\n\n    # .contiguous() returns the tensor itself when already contiguous, so the\n    # caller's inputs are never modified.\n    x = x.contiguous()\n\n    if x.shape[0] == 0:\n        return torch.empty((0, x.shape[1]), dtype=x.dtype, device=x.device)\n\n    y = F.layer_norm(x, (x.shape[-1],), weight, bias, EPS)\n    return y.contiguous()\n\n\ndef reference(inputs: dict) -> torch.Tensor:\n    \"\"\"Independent oracle: explicit formula, float64 accumulation, cast back.\"\"\"\n    x = inputs[\"x\"]\n    weight = inputs[\"weight\"]\n    bias = inputs[\"bias\"]\n\n    x = x.contiguous()\n    m, n = x.shape\n\n    if m == 0:\n        return torch.empty((0, n), dtype=x.dtype, device=x.device)\n\n    x64 = x.to(torch.float64)\n    mean = x64.mean(dim=-1, keepdim=True)\n    var = x64.var(dim=-1, unbiased=False, keepdim=True)\n    y = (x64 - mean) / torch.sqrt(var + EPS)\n    y = y * weight.to(torch.float64) + bias.to(torch.float64)\n\n    return y.to(x.dtype).contiguous()\n\n\n__all__ = [\n    \"get_inputs\",\n    \"get_test_cases\",\n    \"get_benchmark_inputs\",\n    \"run\",\n    \"reference\",\n]\n";
const retainedReportJson = "{\n  \"schemaVersion\": \"operator-studio.materializer-report/v1\",\n  \"missionId\": \"MIS_MVP5PRJ8\",\n  \"operator\": \"layer_norm\",\n  \"summary\": \"Materialized a single-file PyTorch eager LayerNorm baseline from the frozen Mission semantics (semantic fallback, no upstream source). Implements last-dimension normalization with biased variance and eps=1e-5, y = (x - mean) / sqrt(var + 1e-5) * weight + bias. Provides 24 deterministic named correctness cases covering minimal, representative, boundary and ragged categories (including the M=0 empty-tensor edge case), and three benchmark profiles with 'large' first as the Accept Gate metric. The correctness oracle is an independent float64-accumulating implementation of the declared formula.\",\n  \"runPyPath\": \"run.py\",\n  \"sourceFiles\": [\n    \"run.py\"\n  ],\n  \"sourceEvidence\": {\n    \"mode\": \"semantic-fallback\",\n    \"authority\": \"agent-semantic\",\n    \"repository\": \"mission-semantic-baseline\",\n    \"semanticSnapshotId\": \"SEM_MVP5PRJA\",\n    \"semanticDigest\": \"sha256:0f5215c4f9cfe32847888ccc0e2e80401d97bced709dbb1f015bc7d3131afb6f\",\n    \"testSpecDigest\": \"sha256:23b884486d86d46388f09bc54897d7435bc5dd4cf37e811ae5f48f5291d48c94\",\n    \"mirrorVerified\": false,\n    \"upstreamAuthorityClaimed\": false\n  },\n  \"testSpec\": {\n    \"schemaVersion\": \"operator-studio.test-spec/v1\",\n    \"acceptancePolicy\": {\n      \"schemaVersion\": \"operator-studio.acceptance-policy/v1\",\n      \"protectedProfiles\": [\"primary\", \"small\", \"large\"],\n      \"maxRegressionFraction\": 0,\n      \"successTarget\": {\"mode\": \"relative-improvement\", \"value\": 0.2}\n    },\n    \"generation\": {\n      \"owner\": \"baseline-materializer-agent\",\n      \"source\": \"authoritative-semantics\",\n      \"deterministic\": true,\n      \"seed\": 0\n    },\n    \"correctness\": {\n      \"requestedCases\": 24,\n      \"requiredCategories\": [\"minimal\", \"representative\", \"boundary\", \"ragged\"],\n      \"atol\": 0.001,\n      \"rtol\": 0.001,\n      \"requireNamedCases\": true,\n      \"dtypeTolerance\": {\"float32\": {\"atol\": 0.0001, \"rtol\": 0.0001}},\n      \"toleranceScope\": \"output-dtype\",\n      \"requireCosDiffBelow\": 0.00001,\n      \"tensors\": {\n        \"inputs\": [\n          {\"name\": \"x\", \"dtype\": \"float32\", \"shape\": [\"M\", \"N\"], \"layout\": \"contiguous\"},\n          {\"name\": \"weight\", \"dtype\": \"float32\", \"shape\": [\"N\"], \"layout\": \"contiguous\"},\n          {\"name\": \"bias\", \"dtype\": \"float32\", \"shape\": [\"N\"], \"layout\": \"contiguous\"}\n        ],\n        \"outputs\": [\n          {\"name\": \"y\", \"dtype\": \"float32\", \"shape\": [\"M\", \"N\"], \"layout\": \"contiguous\"}\n        ]\n      }\n    },\n    \"benchmark\": {\n      \"requiredProfiles\": [\"primary\", \"small\", \"large\"],\n      \"warmup\": 50,\n      \"repeats\": 200,\n      \"metrics\": [\"p50_us\", \"p95_us\", \"min_us\", \"max_us\"],\n      \"primaryProfile\": \"large\",\n      \"settleTolerance\": 0.02,\n      \"maxSettlements\": 8\n    }\n  },\n  \"materializedCases\": {\n    \"correctness\": [\n      {\"name\": \"minimal-1x1\", \"category\": \"minimal\", \"M\": 1, \"N\": 1},\n      {\"name\": \"minimal-1x8\", \"category\": \"minimal\", \"M\": 1, \"N\": 8},\n      {\"name\": \"minimal-2x4\", \"category\": \"minimal\", \"M\": 2, \"N\": 4},\n      {\"name\": \"minimal-4x1\", \"category\": \"minimal\", \"M\": 4, \"N\": 1},\n      {\"name\": \"minimal-empty-M0-N16\", \"category\": \"minimal\", \"M\": 0, \"N\": 16},\n      {\"name\": \"representative-32x128\", \"category\": \"representative\", \"M\": 32, \"N\": 128},\n      {\"name\": \"representative-64x256\", \"category\": \"representative\", \"M\": 64, \"N\": 256},\n      {\"name\": \"representative-128x512\", \"category\": \"representative\", \"M\": 128, \"N\": 512},\n      {\"name\": \"representative-256x1024\", \"category\": \"representative\", \"M\": 256, \"N\": 1024},\n      {\"name\": \"representative-512x768\", \"category\": \"representative\", \"M\": 512, \"N\": 768},\n      {\"name\": \"boundary-1x4096\", \"category\": \"boundary\", \"M\": 1, \"N\": 4096},\n      {\"name\": \"boundary-4096x1\", \"category\": \"boundary\", \"M\": 4096, \"N\": 1},\n      {\"name\": \"boundary-1x1023\", \"category\": \"boundary\", \"M\": 1, \"N\": 1023},\n      {\"name\": \"boundary-7x1025\", \"category\": \"boundary\", \"M\": 7, \"N\": 1025},\n      {\"name\": \"boundary-1024x128\", \"category\": \"boundary\", \"M\": 1024, \"N\": 128},\n      {\"name\": \"boundary-2x2048\", \"category\": \"boundary\", \"M\": 2, \"N\": 2048},\n      {\"name\": \"ragged-3x5\", \"category\": \"ragged\", \"M\": 3, \"N\": 5},\n      {\"name\": \"ragged-17x33\", \"category\": \"ragged\", \"M\": 17, \"N\": 33},\n      {\"name\": \"ragged-65x129\", \"category\": \"ragged\", \"M\": 65, \"N\": 129},\n      {\"name\": \"ragged-100x37\", \"category\": \"ragged\", \"M\": 100, \"N\": 37},\n      {\"name\": \"ragged-501x97\", \"category\": \"ragged\", \"M\": 501, \"N\": 97},\n      {\"name\": \"ragged-13x257\", \"category\": \"ragged\", \"M\": 13, \"N\": 257},\n      {\"name\": \"ragged-999x13\", \"category\": \"ragged\", \"M\": 999, \"N\": 13},\n      {\"name\": \"ragged-256x3\", \"category\": \"ragged\", \"M\": 256, \"N\": 3}\n    ],\n    \"benchmarks\": [\n      {\"name\": \"large\", \"M\": 4096, \"N\": 4096, \"role\": \"primaryProfile\"},\n      {\"name\": \"primary\", \"M\": 2048, \"N\": 2048},\n      {\"name\": \"small\", \"M\": 256, \"N\": 512}\n    ],\n    \"caseCount\": 24,\n    \"categoryCoverage\": {\n      \"minimal\": 5,\n      \"representative\": 5,\n      \"boundary\": 6,\n      \"ragged\": 8\n    }\n  },\n  \"assumptions\": [\n    \"LayerNorm is applied along the last dimension only; there is no normalization over other axes, no optional bias flag and no dropout.\",\n    \"Variance is biased (population, unbiased=False), matching torch.nn.functional.layer_norm's default.\",\n    \"Epsilon is exactly 1e-5 and is added after the variance, before the square root.\",\n    \"M=0 is supported as the declared edge case and returns an empty tensor of shape (0, N) with the input dtype and device, for both run() and reference().\",\n    \"Only float32 inputs are materialized, as declared by the tensor contract; the implementation preserves the input dtype.\",\n    \"Inputs are never modified: contiguous() is a no-op for contract-conforming inputs and run() writes to a fresh output tensor.\",\n    \"Input tensors are materialized on CUDA when it is available (target hardware nvidia-gpu) and on CPU otherwise; both run() and reference() operate on the input device.\",\n    \"The weight and bias vectors are drawn with standard normal values, since the semantics do not constrain their initialization.\",\n    \"Benchmark shapes are chosen by this materializer because benchmarkContract.profiles was empty; 'large' (4096x4096) is first and is the Accept Gate metric.\",\n    \"All per-case randomness comes from fixed seeds, so get_test_cases() and get_benchmark_inputs() are deterministic.\"\n  ],\n  \"unsupported\": {\n    \"upstreamSource\": \"No upstream repository, commit or code was available; this is a semantic fallback with no upstream authority, correctness claim or performance claim.\",\n    \"execution\": \"semanticContract.execution is empty; no stream, device placement policy or autocast behavior is specified.\",\n    \"masks\": \"semanticContract.masks is empty; no masked normalization, padding handling or sequence-length input is supported.\",\n    \"cache\": \"semanticContract.cache is empty; no cached mean/rstd state is modeled.\",\n    \"dtypes\": \"Only float32 is materialized; float16/bfloat16/float64 behavior is not specified by the semantics.\",\n    \"layouts\": \"Only contiguous inputs are supported by the contract; non-contiguous strides and channels-last layouts are unsupported.\",\n    \"specialValues\": \"NaN/Inf propagation is not specified by the semantics and is not asserted by any case.\",\n    \"profiles\": \"benchmarkContract.profiles was empty, so no authoritative benchmark shapes existed; shapes were chosen locally by the materializer.\",\n    \"immutableRules\": \"semanticSnapshot.semanticContract.immutableRules is empty.\"\n  },\n  \"invariantsHonored\": [\n    \"输出 dtype 与输入一致\",\n    \"不修改输入\"\n  ]\n}\n";
const retainedRunPySha256 = 'f56c0ddfdcf39088eaabc3e56b0105d45870659cd02a2a9bc20979aa974d2c74';
const retainedReportSha256 = '6298686428aa11a8bf42dbb7df95b80e2583da2479711a275f97c08ea1e1dcdc';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(hash(retainedRunPy), retainedRunPySha256);
assert.equal(hash(retainedReportJson), retainedReportSha256);
assert.match(retainedRunPy, /^from __future__ import annotations$/mu);
const retainedReport = JSON.parse(retainedReportJson);
const ID = 'MIS_MVP5PRJ8', RUN = 'reference_14882df4-dba7-4791-8829-0762c27169c9';
const startedAt = '2026-10-26T00:00:00.000Z';
const originalFailure = { code: 'BASELINE_MATERIALIZER_VALIDATION_FAILED',
  message: 'Materialized baseline run.py 未通过结构校验：missing=- banned=undeclared-import',
  details: { ok: false, missing: [], banned: ['undeclared-import'] } };
const root = await mkdtemp(path.join(os.tmpdir(), 'reference-revalidation-'));
const bodyFor = state => ({ expectedRunId: RUN, expectedSemanticDigest: state.semanticSnapshot.digest,
  expectedSnapshotVersion: state.semanticSnapshot.version, expectedTestSpecDigest: semanticTestSpecDigest(state.testMatrix.testSpec) });
const invariantProjection = state => Object.fromEntries(['missionPaused', 'missionBudgetStartedAt', 'missionBudgetMs', 'iterationStats',
  'stage', 'agent', 'researchAgent', 'benchmark', 'testMatrix', 'semanticSnapshot', 'candidateEvaluations', 'currentBest', 'runHistory', 'patchApplied',
  'workflowRecovery', 'commandJournalSeq'].map(key => [key, structuredClone(state[key])]));

const harness = async (name, { runPy = retainedRunPy, report = { ...retainedReport, unsupported: [] }, rawReport = false } = {}) => {
  const home = path.join(root, name), workspace = path.join(home, 'artifacts', 'reference-preparation', RUN);
  await mkdir(workspace, { recursive: true });
  const domain = createMissionProjectState({ rootDir: home, workspaceDir: path.join(home, 'workspace'),
    workspaceDirForMission: id => path.join(home, id, 'workspace'), missionSourceDirFor: id => path.join(home, id, 'sources') });
  const state = domain.normalizeMissionState({ missions: [], projects: [], activeMissionId: null, activeProjectId: null,
    stateVersion: 7, commandJournalSeq: 1 });
  domain.createMission(state, { title: 'Retained LayerNorm reference validation fixture', goal: 'Preserve last-dimension LayerNorm semantics.',
    operator: 'layer_norm', repository: path.join(home, 'repository'), hardware: ['nvidia-gpu'],
    implementation: { language: 'pytorch-python' }, executionMode: 'generate-only', missionPaused: true, missionBudgetMs: 2400000,
    sourcePolicy: { mode: 'existing-source-project', referencePreparation: 'agent-semantic-v1', allowSemanticFallback: true,
      strictZeroSource: false, webResearchEnabled: false }, sourceFiles: [{ path: 'run.py', role: 'entrypoint' }],
    semanticDraft: { operator: 'layer_norm', inputs: retainedReport.testSpec.correctness.tensors.inputs,
      outputs: retainedReport.testSpec.correctness.tensors.outputs,
      math: { formula: 'y = (x - mean(x, -1)) / sqrt(var(x, -1) + 1e-5) * weight + bias' },
      invariants: ['Preserve output dtype.', 'Never modify inputs.'], edgeCases: { behavior: 'M=0 yields an empty output.' } },
    testMatrix: { environments: ['nvidia-gpu'], stages: ['Correctness', 'Full Benchmark'], testSpec: retainedReport.testSpec } }, { missionId: ID });
  const mission = state.missions.find(item => item.id === ID);
  mission.semanticSnapshot = structuredClone(freezeSemanticSnapshot(mission.semanticSnapshot, { now: startedAt }));
  state.semanticSnapshot = structuredClone(mission.semanticSnapshot);
  const binding = { schemaVersion: REFERENCE_PREPARATION_SCHEMA, missionId: ID, projectId: mission.projectId,
    requestId: 'retained_reference_request', runId: RUN, workspace, commandId: 'cmd_1_prepare-semantic-reference', effectId: 'retained_reference_effect',
    expectedSemanticDigest: state.semanticSnapshot.digest, expectedSnapshotVersion: state.semanticSnapshot.version,
    expectedTestSpecDigest: semanticTestSpecDigest(state.testMatrix.testSpec), startedAt,
    deadlineAt: new Date(Date.parse(startedAt) + REFERENCE_PREPARATION_BUDGET_MS).toISOString() };
  const source = buildReferencePreparationSource(mission, binding);
  state.baseline = { ...state.baseline, source, oracleRunPy: null, materializer: { status: 'failed', phase: 'Baseline materializer 结果校验失败',
    progress: 100, runId: RUN, missionId: ID, runtimeKind: 'codex-cli', materializationDir: workspace, source: structuredClone(source),
    matrix: structuredClone(state.testMatrix), startedAt, completedAt: '2026-10-26T00:02:00.000Z', budgetMs: REFERENCE_PREPARATION_BUDGET_MS,
    error: structuredClone(originalFailure), result: null, resourceRelease: { confirmed: true, status: 'confirmed' },
    preparation: { schemaVersion: REFERENCE_PREPARATION_SCHEMA, binding, snapshot: structuredClone(state.semanticSnapshot),
      testSpec: structuredClone(state.testMatrix.testSpec), history: [], confirmation: null } } };
  domain.projectActiveMission(state);
  const stateFile = path.join(home, 'state.json'), codeFile = path.join(workspace, 'run.py'), reportFile = path.join(workspace, 'materializer-report.json');
  await writeFile(stateFile, JSON.stringify(state));
  await writeFile(codeFile, runPy);
  await writeFile(reportFile, rawReport ? retainedReportJson : JSON.stringify(report));
  const sourceBytes = { code: await readFile(codeFile), report: await readFile(reportFile) };
  const loadState = async () => JSON.parse(await readFile(stateFile, 'utf8'));
  const persistState = async next => { domain.projectActiveMission(next); next.stateVersion++;
    await writeFile(`${stateFile}.next`, JSON.stringify(next)); await rename(`${stateFile}.next`, stateFile); return structuredClone(next); };
  const providerCalls = [], calls = { revalidate: 0, command: 0 };
  const forbiddenProviderMethod = name => async () => { providerCalls.push(name); throw new Error(`Revalidation must not invoke Provider.${name}.`); };
  const client = Object.fromEntries(['describe', 'start', 'readRun', 'readEvents', 'eventText', 'cancel', 'verifyStartupFailure']
    .map(name => [name, forbiddenProviderMethod(name)]));
  const runtime = createAgentRuntime({ mode: 'codex-cli', codexClient: client, codexWorkspace: home });
  assert.equal(typeof runtime.revalidateBaselineMaterialization, 'function', 'The actual Agent Runtime must expose the read-only artifact revalidation port.');
  const journal = createCommandJournal({ filePath: path.join(home, 'command-journal.jsonl') });
  const service = createReferencePreparationService({ loadState, persistState, journal, registry: {},
    executeCommand: async () => { calls.command++; throw new Error('Artifact revalidation cannot start a journalled Provider command.'); },
    revalidateMaterializer: async input => { calls.revalidate++; return runtime.revalidateBaselineMaterialization(input); },
    now: () => '2026-10-26T01:00:00.000Z' });
  const json = (response, status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
  const route = createReferencePreparationRoutes({ json, readJson, referencePreparation: service });
  const server = createServer(async (request, response) => {
    try { if (!await route({ request, response, url: new URL(request.url, 'http://127.0.0.1') })) json(response, 404, { code: 'NOT_FOUND' }); }
    catch (error) { json(response, error.status || 500, { code: error.code || null, message: error.message }); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const request = async (body, suffix = 'revalidate') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/missions/${ID}/reference/${suffix}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    return { status: response.status, body: await response.json() };
  };
  return { request, loadState, persistState, calls, providerCalls, journal, sourceBytes,
    assertBytes: async () => { assert.deepEqual(await readFile(codeFile), sourceBytes.code); assert.deepEqual(await readFile(reportFile), sourceBytes.report); },
    close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
};
const assertProviderAbsent = async fixture => {
  assert.deepEqual(fixture.providerCalls, []);
  assert.equal(fixture.calls.command, 0);
  assert.deepEqual(await fixture.journal.readAll(), []);
  await fixture.assertBytes();
};
const assertPreserved = (before, after) => {
  assert.deepEqual(invariantProjection(after), invariantProjection(before));
  assert.equal(after.baseline.status, 'missing'); assert.equal(after.baseline.evidence, null); assert.equal(after.baseline.oracleRunPy, null);
  const original = before.baseline.materializer, current = after.baseline.materializer;
  assert.equal(current.runId, original.runId); assert.equal(current.startedAt, original.startedAt); assert.equal(current.budgetMs, original.budgetMs);
  assert.equal(current.completedAt, original.completedAt, 'Revalidation time cannot replace the original execution exit time.');
  assert.equal(current.materializationDir, original.materializationDir);
  assert.deepEqual(current.preparation.binding, original.preparation.binding);
  assert.deepEqual(current.preparation.snapshot, original.preparation.snapshot);
  assert.deepEqual(current.preparation.testSpec, original.preparation.testSpec);
  assert.equal(current.preparation.confirmation, null);
  assert.equal(current.resourceRelease.confirmed, true);
  const history = current.preparation.revalidations;
  assert.ok(Array.isArray(history) && history.length >= 1);
  assert.deepEqual(history[0].previous, { status: original.status, phase: original.phase, error: originalFailure,
    completedAt: original.completedAt, runPyDigest: null }, 'The original validation failure and exit facts are retained exactly.');
  for (const item of history) { assert.equal(item.runId, original.runId); assert.equal(item.modelInvoked, false); assert.equal(item.providerStarted, false); }
  assert.equal(history.at(-1).status, current.status); assert.deepEqual(history.at(-1).error, current.error);
};

try {
  // The source bytes are the exact retained failure. Only the isolated positive
  // report supplies the required empty unsupported array; the real report's
  // unsupported object is tested separately and never treated as success.
  const valid = await harness('valid-contract-report');
  try {
    const before = await valid.loadState(), result = await valid.request(bodyFor(before));
    assert.equal(result.status, 200, result.body.message); assert.equal(result.body.revalidated, true); assert.equal(result.body.runId, RUN);
    const after = await valid.loadState();
    assert.equal(after.baseline.materializer.status, 'completed', JSON.stringify(after.baseline.materializer.error));
    assert.equal(after.baseline.materializer.result.runPy, retainedRunPy);
    assert.equal(after.baseline.materializer.error, null);
    assert.deepEqual(result.body.materializer, after.baseline.materializer);
    assertPreserved(before, after); assert.equal(valid.calls.revalidate, 1); await assertProviderAbsent(valid);
  } finally { await valid.close(); }

  for (const [name, options] of [
    ['retained-real-report', { rawReport: true }],
    ['unauthorized-import', { runPy: retainedRunPy.replace('import torch\n', 'import requests\nimport torch\n') }],
    ['report-spec-drift', { report: { ...retainedReport, unsupported: [], testSpec: { ...retainedReport.testSpec,
      correctness: { ...retainedReport.testSpec.correctness, requestedCases: 25 } } } }],
  ]) {
    const fixture = await harness(name, options);
    try {
      const before = await fixture.loadState(), result = await fixture.request(bodyFor(before));
      assert.equal(result.status, 200, result.body.message); assert.equal(result.body.revalidated, true); assert.equal(result.body.runId, RUN);
      const after = await fixture.loadState();
      assert.equal(after.baseline.materializer.status, 'failed'); assert.equal(after.baseline.materializer.result, null);
      assert.ok(after.baseline.materializer.error?.code, 'Revalidation failure retains a concrete validation error.');
      if (name === 'unauthorized-import') assert.equal(after.baseline.materializer.error.code, 'BASELINE_MATERIALIZER_VALIDATION_FAILED');
      if (name === 'retained-real-report') assert.deepEqual(after.baseline.materializer.error.details,
        { field: 'unsupported', expected: 'empty array', actualType: 'object' });
      assertPreserved(before, after); assert.equal(fixture.calls.revalidate, 1); await assertProviderAbsent(fixture);
    } finally { await fixture.close(); }
  }

  for (const name of ['release-pending', 'source-path', 'materializer-source-path', 'materializer-mission', 'workspace', 'semantic-drift', 'spec-drift', 'wrong-run', 'wrong-spec-digest', 'extra-input']) {
    const fixture = await harness(name);
    try {
      let before = await fixture.loadState(), body = bodyFor(before);
      if (name === 'release-pending') before.baseline.materializer.resourceRelease = { confirmed: false, status: 'pending' };
      if (name === 'source-path') before.baseline.source.path = 'foreign/generated-reference/run.py';
      if (name === 'materializer-source-path') before.baseline.materializer.source.path = 'foreign/generated-reference/run.py';
      if (name === 'materializer-mission') before.baseline.materializer.missionId = 'MIS_FOREIGN';
      if (name === 'workspace') before.baseline.materializer.materializationDir = path.join(root, 'foreign-workspace');
      if (name === 'semantic-drift') {
        const snapshot = structuredClone(before.semanticSnapshot); snapshot.semanticContract.math.formula = 'y=x'; snapshot.digest = null;
        before.semanticSnapshot = structuredClone(freezeSemanticSnapshot(snapshot));
        before.missions[0].semanticSnapshot = structuredClone(before.semanticSnapshot);
      }
      if (name === 'spec-drift') { before.testMatrix.testSpec.correctness.requestedCases = 25; before.missions[0].testMatrix = structuredClone(before.testMatrix); }
      if (['release-pending', 'source-path', 'materializer-source-path', 'materializer-mission', 'workspace', 'semantic-drift', 'spec-drift'].includes(name)) before = await fixture.persistState(before);
      if (name === 'wrong-run') body = { ...body, expectedRunId: 'reference_wrong_run' };
      if (name === 'wrong-spec-digest') body = { ...body, expectedTestSpecDigest: `sha256:${'f'.repeat(64)}` };
      if (name === 'extra-input') body = { ...body, force: true };
      const result = await fixture.request(body);
      assert.equal(result.status, name === 'extra-input' ? 400 : 409, `${name}: ${result.body.message}`);
      assert.deepEqual(await fixture.loadState(), before, 'Rejected admission preserves the complete persisted state.');
      assert.equal(fixture.calls.revalidate, 0, 'Rejected identity/resource admission precedes file revalidation.');
      await assertProviderAbsent(fixture);
    } finally { await fixture.close(); }
  }
  console.log('[reference-revalidation-integration] real HTTP/state/runtime file read, retained future-import bytes, original failure history, continued report/import failure and source/spec/release/input refusal passed; no Provider/model/Python/hardware');
} finally {
  assert.ok(path.resolve(root).startsWith(`${path.resolve(os.tmpdir())}${path.sep}`));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
