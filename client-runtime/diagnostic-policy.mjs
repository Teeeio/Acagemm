import { normalizeAnalysisRequest } from './diagnostic-feedback.mjs';

// Pure scheduling from committed, same-Mission measurements. No tool execution.
export function planCandidateDiagnostics({ state, mission, candidate, purpose, backend, matrix, knownTerminalAutomaticRound = false }) {
  if (backend?.kind !== 'local-metax-c500') return null;
  const profile = matrix?.testSpec?.benchmark?.primaryProfile || 'primary';
  const plan = (reason, tools = [], extra = {}) => ({
    schemaVersion: 'operator-studio.diagnostic-plan/v1', policy: 'on-demand',
    reason, profile: typeof profile === 'string' ? profile : 'primary', tools, budgetMs: 180000,
    ...(tools.length ? { baselineComparison: true } : {}),
    ...(purpose === 'candidate' ? { reproducibility: { enabled: false, order: 'ABBA', budgetMs: 45000 } } : {}), ...extra,
  });
  if (purpose !== 'candidate') return plan('baseline_uninstrumented');
  // Dedicated C500 stays liveHardware=false until publication qualification;
  // its existing package/device admission, not that publication flag, guards execution.
  if (backend.mock || backend.simulation || backend.hardwareDisabled || backend.enabled !== true)
    return plan('hardware_execution_disabled');
  if (knownTerminalAutomaticRound === true) return plan('automatic_final_round_no_next_generation');
  const seen = new Set();
  const history = (state.runHistory || []).map(row => row.roundFacts).filter(facts => {
    const previous = facts?.previous;
    if (facts?.schemaVersion !== 'operator-studio.round-facts/v1' || previous?.missionId !== mission.id
      || !previous.candidateId || !previous.candidateDigest || !previous.candidateSourceRunId
      || previous.runId !== previous.candidateSourceRunId || !facts.benchmark?.runId
      || facts.benchmark.runId !== previous.queueRequestId || facts.benchmark.status !== 'observed'
      || facts.correctness?.status !== 'passed' || seen.has(facts.benchmark.runId)) return false;
    seen.add(facts.benchmark.runId); return true;
  });
  const latest = history[0];
  const trace = latest?.diagnostics?.tracer;
  const hints = [...new Set((trace?.usableForOptimization
    ? trace.diagnosticContext?.kernelSelection?.names || [] : [])
    .filter(name => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,199}$/.test(name)))].slice(0, 8);
  const requested = candidate?.sourceRunId && candidate.sourceRunId === state.agent?.runId
    ? normalizeAnalysisRequest(candidate.analysisRequest) : null;
  const firstTraceReason = 'first_valid_candidate: observe actual sample kernels and launch resources to choose the next implementation hypothesis; not bottleneck proof';
  if (requested) {
    let tools = [...requested.tools], reason = `model_request: ${requested.reason}`;
    if (tools.includes('profiler')) {
      // These are optional collection prerequisites, not candidate/test admission.
      // Validated prose is still a hypothesis, not a machine-verified causal claim.
      const planning = candidate.iterationPlanning, binding = planning?.binding, hypothesis = candidate.iterationPlan;
      const nonempty = value => typeof value === 'string' && Boolean(value.trim());
      const boundPlan = planning?.status === 'validated' && binding?.missionId === mission.id
        && (binding.projectId ?? null) === (mission.projectId ?? null)
        && nonempty(candidate.patchDigest) && binding.candidateDigest === candidate.patchDigest
        && binding.sourceRunId === candidate.sourceRunId
        && (!binding.sourceSetDigest && !candidate.sourceObservation?.sourceSetDigest
          || binding.sourceSetDigest === candidate.sourceObservation?.sourceSetDigest)
        && hypothesis?.schemaVersion === 'operator-studio.iteration-plan/v1'
        && nonempty(hypothesis.hypothesis) && nonempty(hypothesis.falsification)
        && nonempty(hypothesis.expectedEffect?.metric) && nonempty(hypothesis.expectedEffect?.direction)
        && nonempty(hypothesis.expectedEffect?.reason);
      const refusal = !requested.metrics?.length ? 'profiler_request_missing_metrics'
        : !boundPlan ? 'profiler_request_plan_unbound' : null;
      if (refusal) {
        tools = tools.filter(tool => tool !== 'profiler');
        reason = `${refusal}: ${requested.reason}`;
      } else if (!tools.includes('tracer')) tools.unshift('tracer');
    }
    // The first correct candidate still gives the next plan actual launch facts.
    // The coordinator starts any diagnostics only after complete formal success.
    if (!tools.length && !history.length) tools = ['tracer'];
    return plan(reason, tools, {
      ...(hints.length ? { kernelNames: hints } : {}),
      ...(tools.includes('profiler') ? { metrics: requested.metrics,
        ...(requested.role !== undefined ? { role: requested.role } : {}) } : {}),
    });
  }
  if (!history.length) return plan(firstTraceReason, ['tracer']);
  // Historical raw p50 stagnation, regression and prior tool attempts do not
  // identify an unanswered question. Existing bound facts remain historical;
  // no automatic cache hit or new candidate measurement is inferred here.
  return plan('no_diagnostic_request');
}
