import { canonicalJson } from '../execution-package-contract.mjs';

const fail = (code, message, status = 409) => Object.assign(new Error(message), { code, status });

export const createMissionContinuationService = ({ loadState, persistState, executeCommand, journal, registry }) => {
  const create = async (missionId, input = {}) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).sort().join(',') !== 'expectedSemanticDigest,goal,manifestDigest,requestId'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(input.requestId || '')
      || !['expectedSemanticDigest', 'manifestDigest'].every(key => /^sha256:[0-9a-f]{64}$/u.test(input[key] || ''))
      || typeof input.goal !== 'string' || !input.goal.trim() || input.goal.length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(input.goal)) {
      throw fail('MISSION_CONTINUATION_REQUEST_INVALID', '续接需要本次请求标识、原冻结身份和有效的新目标，不能覆盖预算或测试配置。', 400);
    }
    const body = { missionId, ...input, goal: input.goal.trim() };
    const key = `mission-continuation:${missionId}:${body.requestId}`;
    const previous = await journal.findByKey(key);
    if (previous && canonicalJson(previous.body) !== canonicalJson(body)) throw fail('MISSION_CONTINUATION_REQUEST_CONFLICT', '同一次续接请求的目标或来源已变化，请重新打开编辑。');
    const state = structuredClone(await loadState());
    return executeCommand({ state, type: 'mission-goal-continuation', body, journal,
      saveState: persistState, registry, expectedVersion: state.stateVersion });
  };
  return Object.freeze({ create });
};
