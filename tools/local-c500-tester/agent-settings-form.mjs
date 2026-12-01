// Local presentation state only. Runtime settings are read/written by App's
// injected Production API services, never by this form.
export const agentSettingsModes = Object.freeze([
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'codex-cli', label: 'Codex CLI' },
]);
export const agentReasoningEfforts = Object.freeze(['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const settingKeys = ['mode', 'claudeModel', 'codexModel', 'codexReasoningEffort'];
export const agentSettingsValues = (settings = {}) => ({
  mode: settings.mode || 'claude-code', claudeModel: settings.claudeModel || '',
  codexModel: settings.codexModel || '', codexReasoningEffort: settings.codexReasoningEffort || '',
});
export const agentBackendLabel = mode => agentSettingsModes.find(item => item.value === mode)?.label || mode || '未知';
export const agentSettingsFields = (settings, document) => [
  { key: 'mode', label: 'Agent 后端', type: 'choice', options: agentSettingsModes.filter(item => document?.backends === undefined || document.backends.some(backend => backend.id === item.value && backend.available)).map(item => item.value) },
  { key: settings.mode === 'codex-cli' ? 'codexModel' : 'claudeModel', label: '模型 ID', type: 'text' },
  ...(settings.mode === 'codex-cli' ? [{ key: 'codexReasoningEffort', label: '推理强度', type: 'choice', options: agentReasoningEfforts }] : []),
  { key: 'save', label: '保存设置', type: 'action' },
];
export const agentSettingsDirty = (settings, document) => settingKeys.some(key => settings[key] !== agentSettingsValues(document?.settings)[key]);
export const refreshAgentSettingsDraft = (draft, previous, next) => {
  const before = agentSettingsValues(previous?.settings), after = agentSettingsValues(next.settings);
  if (!previous) return after;
  return Object.fromEntries(settingKeys.map(key => [key, draft[key] !== before[key] ? draft[key] : after[key]]));
};

export const editAgentSettings = ({ settings, document, fieldIndex = 0, input = '', key = {} }) => {
  const fields = agentSettingsFields(settings, document), index = Math.min(fieldIndex, fields.length - 1), field = fields[index];
  const result = { settings, fieldIndex: index };
  if (key.ctrl && input === 's' || key.return && field.type === 'action') return { ...result, save: true };
  const step = key.upArrow || key.tab && key.shift ? -1 : key.downArrow || key.tab || key.return ? 1 : 0;
  if (step) return { ...result, fieldIndex: (index + step + fields.length) % fields.length };
  let value = settings[field.key];
  if (key.ctrl && input === 'u' && field.key !== 'mode' && field.type !== 'action') value = '';
  else if (field.type === 'choice' && (key.leftArrow || key.rightArrow || input === ' ')) {
    if (!field.options.length) return result;
    const current = field.options.indexOf(value);
    value = current === -1 ? field.options[key.leftArrow ? field.options.length - 1 : 0]
      : field.options[(current + (key.leftArrow ? -1 : 1) + field.options.length) % field.options.length];
  } else if (field.type === 'text') {
    if (key.backspace || key.delete) value = Array.from(value).slice(0, -1).join('');
    else if (input && !key.ctrl && !key.meta) value += input.replace(/[\u0000-\u001f\u007f]/gu, '');
  }
  if (value === settings[field.key] || field.type === 'action') return result;
  return { ...result, settings: { ...settings, [field.key]: value } };
};
