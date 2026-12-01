// Pure connection contracts. Credential-bearing records are adapter/application
// inputs only; every transport projection must pass publicAgentConnection.
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const failure = (code, status, message) => Object.assign(new Error(message), { code, status });
const invalid = () => failure('AGENT_CONNECTION_INVALID', 400, '服务商配置无效，请检查服务商、地址和 API Key。');
const modelInvalid = () => failure('AGENT_CONNECTION_MODEL_INVALID', 400, '模型目录无效，请重新读取服务商模型列表。');
const exactKeys = (value, required, optional = []) => record(value)
  && required.every(key => Object.hasOwn(value, key))
  && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const catalogErrors = Object.freeze({
  AGENT_PROVIDER_AUTH_FAILED: [502, '服务商认证失败，请检查 API Key。'],
  AGENT_PROVIDER_CATALOG_FAILED: [502, '无法读取服务商模型目录，请检查服务地址与网络。'],
  AGENT_PROVIDER_CATALOG_INVALID: [502, '服务商未返回有效模型目录，请检查服务地址与接口兼容性。'],
  AGENT_PROVIDER_CATALOG_TOO_LARGE: [502, '服务商模型目录超过读取上限，请使用较小的兼容目录。'],
  AGENT_PROVIDER_CATALOG_TIMEOUT: [504, '读取服务商模型目录超时，请稍后重试。'],
});
export const agentConnectionCatalogFailure = error => {
  const code = Object.hasOwn(catalogErrors, error?.code || '') ? error.code : 'AGENT_PROVIDER_CATALOG_FAILED';
  return failure(code, ...catalogErrors[code]);
};

export const agentConnectionProviders = Object.freeze([
  Object.freeze({ id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/anthropic', customBaseUrl: false, requiresBaseUrl: false }),
  Object.freeze({ id: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', customBaseUrl: false, requiresBaseUrl: false }),
  Object.freeze({ id: 'anthropic-compatible', name: '自定义 Anthropic 兼容服务', baseUrl: '', customBaseUrl: true, requiresBaseUrl: true }),
]);
export const agentConnectionProvider = id => agentConnectionProviders.find(provider => provider.id === id) || null;
const safeKey = value => typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value);
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);

const normalizeBaseUrl = (input, apiKey) => {
  if (typeof input !== 'string' || input.length > 2048) throw invalid();
  const value = input.trim();
  if (!value || /[\s\\?#]/u.test(value)) throw invalid();
  let url;
  try { url = new URL(value); } catch { throw invalid(); }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const loopback = hostname === 'localhost' || hostname === '::1' || /^127\.\d+\.\d+\.\d+$/.test(hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) throw invalid();
  let decoded;
  try { decoded = decodeURIComponent(url.pathname); } catch { throw invalid(); }
  if (apiKey && (value.includes(apiKey) || decoded.includes(apiKey))) throw invalid();
  return url.href.replace(/\/+$/, '');
};

export const normalizeAgentConnectionRequest = input => {
  if (!exactKeys(input, ['providerId', 'apiKey'], ['baseUrl']) || !safeKey(input.apiKey)) throw invalid();
  const provider = agentConnectionProvider(input.providerId);
  if (!provider) throw invalid();
  const baseUrl = normalizeBaseUrl(provider.requiresBaseUrl ? input.baseUrl : provider.baseUrl, input.apiKey);
  if (!provider.requiresBaseUrl && input.baseUrl !== undefined && input.baseUrl !== ''
    && normalizeBaseUrl(input.baseUrl, input.apiKey) !== baseUrl) throw invalid();
  return { providerId: provider.id, apiKey: input.apiKey, baseUrl };
};

export const normalizeAgentConnectionModel = input => {
  if (!exactKeys(input, ['id', 'name']) || typeof input.id !== 'string'
    || !/^[A-Za-z0-9._:/-]{1,128}$/.test(input.id) || typeof input.name !== 'string'
    || !input.name.trim() || input.name.length > 256 || /[\u0000-\u001f\u007f]/u.test(input.name)) throw modelInvalid();
  return { id: input.id, name: input.name.trim() };
};

export const normalizeAgentConnectionModels = input => {
  if (!Array.isArray(input) || !input.length || input.length > 200) throw modelInvalid();
  const models = input.map(normalizeAgentConnectionModel);
  if (new Set(models.map(model => model.id)).size !== models.length) throw modelInvalid();
  return models;
};

export const normalizeAgentConnectionRecord = input => {
  if (!exactKeys(input, ['id', 'providerId', 'name', 'baseUrl', 'apiKey', 'models', 'lastCheckedAt'])
    || !safeId(input.id)) throw invalid();
  const request = normalizeAgentConnectionRequest({ providerId: input.providerId, apiKey: input.apiKey, baseUrl: input.baseUrl });
  const provider = agentConnectionProvider(request.providerId);
  const models = normalizeAgentConnectionModels(input.models);
  if (input.name !== provider.name || typeof input.lastCheckedAt !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.lastCheckedAt)
    || !Number.isFinite(Date.parse(input.lastCheckedAt))
    || new Date(input.lastCheckedAt).toISOString() !== input.lastCheckedAt
    || models.some(model => model.id.includes(request.apiKey) || model.name.includes(request.apiKey))) throw invalid();
  return { id: input.id, ...request, name: provider.name, models, lastCheckedAt: input.lastCheckedAt };
};

export const normalizeAgentConnectionsDocument = input => {
  if (!exactKeys(input, ['schemaVersion', 'revision', 'connections']) || input.schemaVersion !== 1
    || !Number.isSafeInteger(input.revision) || input.revision < 0
    || !Array.isArray(input.connections) || input.connections.length > 32) throw invalid();
  const connections = input.connections.map(normalizeAgentConnectionRecord);
  if (new Set(connections.map(connection => connection.id)).size !== connections.length
    || new Set(connections.map(connection => `${connection.providerId}\n${connection.baseUrl}`)).size !== connections.length) throw invalid();
  return { schemaVersion: 1, revision: input.revision, connections };
};

export const publicAgentConnection = input => {
  const connection = normalizeAgentConnectionRecord(input);
  return { id: connection.id, providerId: connection.providerId, name: connection.name,
    baseUrl: connection.baseUrl, hasApiKey: true, models: connection.models,
    lastCheckedAt: connection.lastCheckedAt };
};

export const normalizeAgentConnectionId = id => {
  if (!safeId(id)) throw invalid();
  return id;
};
