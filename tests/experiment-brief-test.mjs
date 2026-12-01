import assert from 'node:assert/strict';
import { applyOperatorTestSnapshot, createExperimentBrief } from '../client-runtime/operator-test-evidence.mjs';

// P2 acceptance (IMPLEMENTATION_MAP §4bis): a failed attempt records why it ended and
// what the next one should do. The brief is a projection of the runner's own record —
// its stage is the runner's phase, its coverage is the runner's manifest, and its
// nextAction is the same infrastructure/candidate distinction that decides whether the
// candidate survives. Nothing here may be invented when the runner did not report it.

const coverage = (overrides = {}) => ({
  schemaVersion: 'operator-studio.correctness-coverage/v1',
  requiredCases: 24, plannedCases: 24, executedCases: 6, passedCases: 5,
  skippedCases: 18, skippedReason: 'prefix_failed', complete: false,
  prefix: { size: 2, source: 'frozen', names: ['P1-bfloat16', 'P3-bfloat16'], passed: false },
  ...overrides,
});

const typedError = (overrides = {}) => ({
  code: 'OPERATOR_CORRECTNESS_MISMATCH',
  message: 'case P1-bfloat16: max diff 0.02 exceeds atol 0.001',
  phase: 'correctness',
  role: 'candidate',
  retryable: false,
  details: { case: 'P1-bfloat16', caseIndex: 1, category: 'representative' },
  ...overrides,
});

const candidateFailure = (error = typedError(), cov = coverage()) => ({
  status: 'failed',
  error,
  correctness: {
    status: 'failed', passed: false, total: 24,
    executedCases: 6, passedCases: 5, failedCase: error.details.caseIndex,
    failedCaseName: error.details.case, failedCaseCategory: error.details.category,
    error: error.message, failure: error,
    coverage: cov,
  },
  benchmark: [],
  environment: { source: 'local-c500', liveHardware: true, publishable: false },
  publishable: false,
});

const prefixFailed = createExperimentBrief({ result: candidateFailure() });
assert.equal(prefixFailed.schemaVersion, 'operator-studio.experiment-brief/v1');
assert.equal(prefixFailed.stage, 'correctness', 'the stage is the runner phase verbatim');
assert.equal(prefixFailed.failedCase, 'P1-bfloat16');
assert.deepEqual(prefixFailed.suspectedCause, { kind: 'candidate_implementation', basis: 'OPERATOR_CORRECTNESS_MISMATCH @ P1-bfloat16' });
assert.equal(prefixFailed.nextAction, 'fix_failed_case', 'a candidate mismatch is something to fix in the candidate');
assert.deepEqual(prefixFailed.coverage, coverage(), 'the runner manifest is carried through, not recomputed');
assert.equal(prefixFailed.coverage.skippedReason, 'prefix_failed');

// The same aborted run means something different depending on which side of the
// pre-test it stopped: the brief must not flatten that.
const suffixFailed = createExperimentBrief({
  result: candidateFailure(typedError({ details: { case: 'F2-float32', caseIndex: 14, category: 'boundary' } }),
    coverage({ executedCases: 14, passedCases: 13, skippedCases: 10, skippedReason: 'suffix_failed', prefix: { size: 2, source: 'frozen', names: ['P1-bfloat16', 'P3-bfloat16'], passed: true } })),
});
assert.equal(suffixFailed.coverage.skippedReason, 'suffix_failed');
assert.equal(suffixFailed.coverage.prefix.passed, true);
assert.equal(suffixFailed.failedCase, 'F2-float32');
assert.equal(suffixFailed.nextAction, 'fix_failed_case');

// An oracle-side failure is a frozen-contract problem, not the candidate's code.
const oracleFailure = createExperimentBrief({
  result: candidateFailure(typedError({ code: 'OPERATOR_ORACLE_EXCEPTION', role: 'oracle', details: { case: 'M1-float32', caseIndex: 3, category: 'minimal' } })),
});
assert.equal(oracleFailure.suspectedCause.kind, 'oracle_contract');
assert.equal(oracleFailure.suspectedCause.basis, 'OPERATOR_ORACLE_EXCEPTION');
const cacheFailure = createExperimentBrief({ result: candidateFailure(typedError({
  code: 'OPERATOR_REFERENCE_CACHE_FAILURE', role: 'backend', message: 'reference cache input bytes unavailable',
})) });
assert.equal(cacheFailure.suspectedCause.kind, 'environment');
assert.equal(cacheFailure.nextAction, 'retest_same_candidate');

// A run that never reached the case loop has no failed case, and says so.
const notRun = createExperimentBrief({
  result: {
    status: 'failed',
    error: typedError({ code: 'OPERATOR_MATRIX_INVALID', message: 'matrix.environments must select only C550', phase: 'preflight', role: 'backend', details: {} }),
    correctness: { status: 'not_run', passed: null, total: 24, executedCases: 0, passedCases: 0, failedCase: null, failedCaseName: null, failure: null, coverage: coverage({ executedCases: 0, passedCases: 0, skippedCases: 24, skippedReason: 'not_run' }) },
    benchmark: [], publishable: false,
  },
});
assert.equal(notRun.stage, 'preflight');
assert.equal(notRun.failedCase, null);
assert.equal(notRun.suspectedCause.kind, 'unknown');
assert.equal(notRun.coverage.complete, false);

// Transport failure: the attempt never reached the runner. No phase exists, so it must
// not borrow one; the candidate is preserved and the next action is a retest.
const infra = createExperimentBrief({ error: { code: 'REMOTE_UNREACHABLE', message: 'remote API unreachable: Client network socket disconnected' } });
assert.equal(infra.stage, 'not_run');
assert.equal(infra.failedCase, null);
assert.equal(infra.coverage, null, 'an attempt with no runner record has no coverage to report');
assert.equal(infra.nextAction, 'retest_same_candidate');
assert.equal(infra.suspectedCause.kind, 'environment');

// A queue-waiting deadline is not an observation about the candidate.
const waitingDeadline = createExperimentBrief({
  error: { code: 'REMOTE_DEADLINE_EXCEEDED', message: 'queue wait exceeded', phase: 'waiting', role: 'backend' },
});
assert.equal(waitingDeadline.nextAction, 'retest_same_candidate');

// A runner that ran the candidate and then timed out is a real observation. The brief
// follows the existing policy (the candidate is rejected) instead of inventing a
// third rule for timeouts.
const executionTimeout = createExperimentBrief({
  error: { code: 'REMOTE_TEST_FAILED', message: 'Compute runner did not return before the task timeout.' },
});
assert.equal(executionTimeout.nextAction, 'fix_failed_case');
assert.equal(executionTimeout.stage, 'not_run');

// Legacy records predate coverage. They report its absence; nothing is backfilled.
assert.equal(createExperimentBrief({ error: { code: 'REMOTE_TEST_FAILED', message: 'failed' } }).coverage, null);
assert.equal(createExperimentBrief({}).stage, 'not_run');
assert.equal(createExperimentBrief({}).nextAction, 'fix_failed_case');

// Projection into Mission state: the brief lands on the failure record when the
// candidate is judged, and on the benchmark on both branches so an infrastructure
// failure — which must never be remembered as a candidate failure — still explains
// itself to the next round.
const createState = () => ({
  activeMissionId: 'MIS_BRIEF',
  appliedCandidateId: 'candidate-brief',
  missions: [{ id: 'MIS_BRIEF', title: 'Brief Operator', goal: '将 latency p50 控制在 45 us 以下', metric: 'latency p50', hardware: ['C500'], baseline: { required: true, status: 'complete', kind: 'pytorch_reference', evidence: { kind: 'pytorch_reference', status: 'complete', value: 50, unit: 'us', liveHardware: true } } }],
  stage: 'validation',
  agent: { runtimeKind: 'codex-cli', status: 'executing', messages: [], currentAction: null },
  benchmark: { status: 'running', purpose: 'candidate', testTaskId: 'task-brief', runId: 'run-brief', matrix: { correctnessCases: 24 }, candidate: { id: 'candidate-brief', digest: 'sha256:brief' } },
  decisionReview: { status: 'idle', policy: { id: 'policy.test' } },
  candidateEvaluations: [{ id: 'candidate-brief', title: 'Brief Candidate', files: 'kernel.cu', patchDigest: 'sha256:brief' }],
  failureRecords: [],
  knowledgeDrafts: [],
  runtimeEvents: [],
  auditEvents: [],
  currentBest: { candidateId: null, value: '--' },
  testMatrix: { correctnessCases: 24 },
});

const candidateState = createState();
applyOperatorTestSnapshot(candidateState, { taskId: 'task-brief', status: 'failed', progress: 100, completedAt: '2026-09-21T00:00:00.000Z', result: candidateFailure() });
assert.equal(candidateState.failureRecords.length, 1);
assert.deepEqual(candidateState.failureRecords[0].experimentBrief, prefixFailed);
assert.deepEqual(candidateState.benchmark.experimentBrief, prefixFailed);

const infraState = createState();
applyOperatorTestSnapshot(infraState, { taskId: 'task-brief', status: 'failed', progress: 100, completedAt: '2026-09-21T00:00:00.000Z', error: { code: 'REMOTE_UNREACHABLE', message: 'remote API unreachable' } });
assert.equal(infraState.failureRecords.length, 0, 'an infrastructure failure is never recorded as a candidate failure');
assert.equal(infraState.benchmark.experimentBrief.nextAction, 'retest_same_candidate');
assert.equal(infraState.benchmark.experimentBrief.stage, 'not_run');
assert.equal(infraState.agent.status, 'awaiting_action');

console.log('[experiment-brief] stage, failed case, suspected cause, routed next action, coverage and projection dispositions passed');
