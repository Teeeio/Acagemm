import { normalizeAgentRuntimeMode } from './agent-runtime/capabilities.mjs';

const fields = Object.freeze(['mode', 'claudeModel', 'codexModel', 'codexReasoningEffort']);
const modes = new Set(['claude-code', 'codex-cli']);
const efforts = new Set(['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const modelId = /^[a-zA-Z0-9._:/-]{1,128}$/;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = () => Object.assign(new Error('Agent 设置格式无效，请检查后端、模型和推理强度。'), {
  code: 'AGENT_SETTINGS_INVALID', status: 400,
});

// Credentials remain in the separate connection store. This closed settings DTO
// carries only an optional opaque connection identity, never an API key.
export const normalizeAgentSettings = input => {
  const hasConnection = record(input) && Object.hasOwn(input, 'connectionId');
  if (!record(input) || Object.keys(input).length !== fields.length + Number(hasConnection)
    || fields.some(field => !Object.hasOwn(input, field) || typeof input[field] !== 'string')
    || !modes.has(input.mode)
    || [input.claudeModel, input.codexModel].some(value => value !== '' && !modelId.test(value))
    || !efforts.has(input.codexReasoningEffort)
    || hasConnection && (typeof input.connectionId !== 'string'
      || input.connectionId !== '' && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(input.connectionId)
      || input.connectionId && input.mode !== 'claude-code')) throw invalid();
  return { ...Object.fromEntries(fields.map(field => [field, input[field]])),
    ...(hasConnection ? { connectionId: input.connectionId } : {}) };
};

export const agentSettingsFromEnvironment = (environment = {}) => {
  const mode = normalizeAgentRuntimeMode(environment.OPERATOR_RUNTIME_MODE || 'claude-code');
  const settings = normalizeAgentSettings({
    mode: modes.has(mode) ? mode : 'claude-code',
    claudeModel: environment.ANTHROPIC_MODEL || '',
    codexModel: environment.OPERATOR_CODEX_MODEL || environment.CODEX_MODEL || '',
    codexReasoningEffort: environment.OPERATOR_CODEX_REASONING_EFFORT || '',
    ...(environment.OPERATOR_AGENT_CONNECTION_ID ? { connectionId: environment.OPERATOR_AGENT_CONNECTION_ID } : {}),
  });
  return { ...settings, mode };
};

export const agentSettingsDisabledReason = (environment = {}) => {
  const mode = normalizeAgentRuntimeMode(environment.OPERATOR_RUNTIME_MODE || 'claude-code');
  if (environment.OPERATOR_LOCAL_C500_MOCK === '1'
    || environment.OPERATOR_LOCAL_C500_SIMULATION === '1'
    || environment.OPERATOR_SIMULATION === '1' || mode === 'reference-fixture') {
    return '模拟运行中的 Agent 设置只读。';
  }
  if (environment.OPERATOR_RUNTIME_CONNECTION_MODE === 'attach-only') return '连接到固定运行实例时，Agent 设置只读。';
  if (environment.OPERATOR_EXPERIMENT_ROOT || environment.OPERATOR_EXPERIMENT_MANIFEST_SHA256) return '受控实验的 Agent 配置已固定。';
  if (environment.OPERATOR_ASCEND_IN_CONTAINER_CONFIG) return '容器部署的 Agent 配置已固定。';
  if (environment.OPERATOR_RETIREMENT_ONLY_CONFIG) return '维护运行中的 Agent 设置只读。';
  if (!modes.has(mode)) return '当前 Agent 后端不支持在此配置。';
  return null;
};

export const applyAgentSettingsEnvironment = (environment, input) => {
  const settings = normalizeAgentSettings(input);
  const result = { ...environment, OPERATOR_RUNTIME_MODE: settings.mode };
  if (settings.connectionId) result.OPERATOR_AGENT_CONNECTION_ID = settings.connectionId;
  else delete result.OPERATOR_AGENT_CONNECTION_ID;
  for (const [key, value] of [
    ['ANTHROPIC_MODEL', settings.claudeModel],
    ['OPERATOR_CODEX_MODEL', settings.codexModel],
    ['OPERATOR_CODEX_REASONING_EFFORT', settings.codexReasoningEffort],
  ]) {
    if (value) result[key] = value;
    else delete result[key];
  }
  // A cleared explicit model must not silently fall through to this alias.
  delete result.CODEX_MODEL;
  return result;
};
