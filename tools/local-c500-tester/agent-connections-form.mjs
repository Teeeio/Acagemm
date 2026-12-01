// Pure view state and input helpers for the model/provider picker. Secrets are
// accepted only by the connect draft and are never part of a display value.
const controlCharacters = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu;
export const agentConnectionText = value => String(value ?? '')
  .replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '').replace(controlCharacters, '');
export const agentConnectionInput = (value, input, key = {}, maximum = 256) => {
  if (key.ctrl && input === 'u') return '';
  if (key.backspace || key.delete) return Array.from(String(value ?? '')).slice(0, -1).join('');
  if (key.ctrl || key.meta || key.return || key.tab || key.escape || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow || key.pageUp || key.pageDown) return String(value ?? '');
  return (String(value ?? '') + agentConnectionText(input)).slice(0, maximum);
};
export const agentConnectionMask = key => key ? '•'.repeat(Math.min(24, Array.from(key).length)) : '粘贴 API Key';
export const createAgentConnectionsState = (document = null) => ({
  document, step: 'providers', query: '', index: 0, providerId: null, connection: null,
  apiKey: '', baseUrl: '', fieldIndex: 0, message: '', error: false, result: null,
});
const matches = (query, values) => !query || values.some(value => agentConnectionText(value).toLowerCase().includes(query));
export const agentConnectionProviderRows = (document, query = '') => {
  const needle = agentConnectionText(query).trim().toLowerCase();
  return [
    ...(document?.connections || []).map(connection => ({
      kind: 'connection', id: connection.id, providerId: connection.providerId,
      name: connection.name, category: '已连接', description: '模型目录已读取', connection,
    })),
    ...(document?.providers || []).map(provider => ({
      kind: 'provider', id: provider.id, providerId: provider.id, name: provider.name,
      category: '连接服务商', description: provider.description || '', provider,
    })),
  ].filter(row => matches(needle, [row.name, row.providerId, row.description]));
};
export const agentConnectionModelRows = (connection, query = '') => {
  const needle = agentConnectionText(query).trim().toLowerCase();
  return (connection?.models || []).filter(model => matches(needle, [model.name, model.id]))
    .map(model => ({ kind: 'model', id: model.id, name: model.name || model.id, model }));
};
export const agentConnectionRows = state => state.step === 'models'
  ? agentConnectionModelRows(state.connection, state.query) : agentConnectionProviderRows(state.document, state.query);
export const agentConnectionFields = provider => [
  { key: 'apiKey', label: 'API Key', maximum: 4096 },
  ...(provider?.customBaseUrl ? [{ key: 'baseUrl', label: '服务地址', maximum: 2048 }] : []),
  { key: 'connect', label: '连接并获取模型', type: 'action' },
];
export const agentConnectionProvider = state => (state.document?.providers || []).find(provider => provider.id === state.providerId);
export const agentConnectionCapacity = (viewport = {}) => Math.max(1, (viewport.rows || 30) - 8);
export const agentConnectionPage = (rows, selectedIndex, capacity) => {
  const lines = [];
  let category;
  rows.forEach((row, index) => {
    if (row.category && row.category !== category) {
      category = row.category;
      lines.push({ kind: 'heading', name: category });
    }
    lines.push({ ...row, index });
  });
  const physicalIndex = Math.max(0, lines.findIndex(row => row.index === selectedIndex));
  const start = Math.floor(physicalIndex / capacity) * capacity;
  return lines.slice(start, start + capacity);
};
export const agentConnectionMove = (index, total, input, key, capacity) => {
  const delta = key.upArrow ? -1 : key.downArrow || key.tab ? 1 : key.pageUp ? -capacity : key.pageDown ? capacity : 0;
  return Math.max(0, Math.min(Math.max(0, total - 1), index + delta));
};
// Do not render server messages: a provider response can include its submitted
// credential or a request URL. A bounded local message gives a retry path.
export const agentConnectionError = (operation, error) => {
  if (error?.status === 401 || error?.status === 403 || error?.code === 'AGENT_PROVIDER_AUTH_FAILED') return `${operation}失败：请检查 API Key 和访问权限；输入已保留。`;
  if (error?.status === 409) return `${operation}失败：配置已变化，请按 R 刷新后重试。`;
  return `${operation}失败：请检查服务地址、网络或 API Key；可按 Enter 重试。`;
};
