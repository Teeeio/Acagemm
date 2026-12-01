import { assertResourcesReleased } from '../cancellation-contract.mjs';
import { inspectRoundBudget } from '../round-budget-contract.mjs';
import { assertKnownOperatorLanguage, normalizeOperatorLanguage } from '../operator-language.mjs';

const admissionFailures = new WeakSet();
export const isTargetAdmissionFailure = error => Boolean(error && typeof error === 'object' && admissionFailures.has(error));

// qualify is a trusted, composition-owned device/environment port. No caller
// report, Mission label, management-tool health or model text grants readiness.
export const createTargetStartAdmission = ({ qualify = null, now = Date.now, isResourceDeferred = () => false } = {}) => {
  if (qualify !== null && typeof qualify !== 'function') throw new TypeError('Target qualification port must be a function.');
  if (typeof isResourceDeferred !== 'function') throw new TypeError('Target resource deferral must be a trusted composition port.');
  return async ({ state, mission = state?.missions?.find(item => item.id === state.activeMissionId), refresh = true, signal } = {}) => {
    if (!qualify || mission?.executionMode === 'generate-only') return;
    assertResourcesReleased(state);
    // Reuse original clocks; qualification never creates or renews a budget.
    const deadlines = [];
    const missionStart = Date.parse(state?.missionBudgetStartedAt || mission?.missionBudgetStartedAt || '');
    const missionBudget = Number(state?.missionBudgetMs ?? mission?.missionBudgetMs);
    if (Number.isFinite(missionStart) && Number.isFinite(missionBudget) && missionBudget > 0) deadlines.push(missionStart + missionBudget);
    const round = inspectRoundBudget(state, { nowMs: now() });
    if (['active', 'expired'].includes(round.status)) deadlines.push(Date.parse(round.deadlineAt));
    const deadline = deadlines.length ? new Date(Math.min(...deadlines)).toISOString() : undefined;
    const implementationLanguage = mission?.implementation == null ? null : normalizeOperatorLanguage(mission.implementation).id;
    try { await qualify({ refresh, signal, deadline, ...(implementationLanguage ? { implementationLanguage } : {}) }); }
    catch (cause) {
      // A guarded resource wait is not a failed target qualification. Preserve
      // the original in-process identity and retry policy for its caller.
      if (isResourceDeferred(cause)) throw cause;
      const error = cause instanceof Error ? cause : new Error(String(cause));
      admissionFailures.add(error);
      error.status ||= 503;
      error.retryable = false;
      error.details = { ...(error.details || {}), nextAction: '目标设备初始化未通过；保留任务和候选，核对受控设备/驱动环境后显式重试。管理工具健康不代表可计算；不重置原预算。' };
      throw error;
    }
  };
};

// Explicit Doctor command over the same composition-owned resolver used for
// actual starts. This endpoint creates no Mission clocks or test verdict.
export const createTargetQualificationService = ({ qualify }) => {
  if (typeof qualify !== 'function') throw new TypeError('Target qualification service requires a trusted port.');
  return Object.freeze({ qualify: async (body = {}) => {
    const invalid = () => Object.assign(new Error('Qualification accepts optional boolean refresh and a canonical implementationLanguage selector only.'), { code: 'TARGET_QUALIFICATION_BODY_INVALID', status: 400 });
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['refresh', 'implementationLanguage'].includes(key))
      || Object.hasOwn(body, 'refresh') && typeof body.refresh !== 'boolean') throw invalid();
    if (Object.hasOwn(body, 'implementationLanguage')) {
      let canonical;
      try { canonical = assertKnownOperatorLanguage({ id: body.implementationLanguage, language: body.implementationLanguage }).id; } catch { throw invalid(); }
      if (typeof body.implementationLanguage !== 'string' || canonical !== body.implementationLanguage) throw invalid();
    }
    return qualify({ refresh: body.refresh === true, ...(Object.hasOwn(body, 'implementationLanguage') ? { implementationLanguage: body.implementationLanguage } : {}) });
  } });
};
