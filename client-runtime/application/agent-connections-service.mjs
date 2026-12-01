import { agentConnectionProviders, agentConnectionProvider, normalizeAgentConnectionId,
  normalizeAgentConnectionRequest, normalizeAgentConnectionRecord, normalizeAgentConnectionsDocument,
  publicAgentConnection, agentConnectionCatalogFailure } from '../agent-connections.mjs';

const failure = (code, status, message) => Object.assign(new Error(message), { code, status });
const emptyDocument = () => ({ schemaVersion: 1, revision: 0, connections: [] });
export const createAgentConnectionsService = ({ store, catalog, disabledReason = null, newId,
  now = () => new Date().toISOString() } = {}) => {
  if (typeof store?.read !== 'function' || typeof store?.write !== 'function'
    || typeof catalog?.discover !== 'function' || typeof newId !== 'function' || typeof now !== 'function') {
    throw new TypeError('Agent connections require storage, catalog, identity and clock ports.');
  }
  const requireEditable = () => {
    if (disabledReason !== null) throw failure('AGENT_CONNECTIONS_READ_ONLY', 403, '当前运行的服务商连接设置只读。');
  };
  const document = async () => normalizeAgentConnectionsDocument(await store.read() || emptyDocument());
  const discover = async request => {
    try { return await catalog.discover(request); } catch (error) { throw agentConnectionCatalogFailure(error); }
  };
  const read = async () => ({ providers: agentConnectionProviders.map(provider => ({ ...provider })),
    connections: disabledReason === null ? (await document()).connections.map(publicAgentConnection) : [],
    editable: disabledReason === null, disabledReason });
  let queue = Promise.resolve();
  const serialize = action => {
    const pending = queue.then(action);
    queue = pending.catch(() => {});
    return pending;
  };
  const persist = async (previous, connection) => {
    if (previous.revision === Number.MAX_SAFE_INTEGER) throw failure('AGENT_CONNECTION_REVISION_EXHAUSTED', 409, '服务商配置版本无法继续递增。');
    const connections = previous.connections.filter(item => item.id !== connection.id);
    if (connections.length >= 32) throw failure('AGENT_CONNECTION_LIMIT', 409, '服务商连接数量已达上限。');
    connections.push(connection);
    await store.write({ schemaVersion: 1, revision: previous.revision + 1, connections });
    return publicAgentConnection(connection);
  };
  const connect = body => {
    try { requireEditable(); } catch (error) { return Promise.reject(error); }
    return serialize(async () => {
      const request = normalizeAgentConnectionRequest(body);
      const previous = await document();
      const existing = previous.connections.find(item => item.providerId === request.providerId && item.baseUrl === request.baseUrl);
      const models = await discover(request);
      const connection = normalizeAgentConnectionRecord({ id: existing?.id || newId(), ...request,
        name: agentConnectionProvider(request.providerId).name, models, lastCheckedAt: now() });
      return persist(previous, connection);
    });
  };
  const refresh = (id, body) => {
    try { requireEditable(); } catch (error) { return Promise.reject(error); }
    return serialize(async () => {
      normalizeAgentConnectionId(id);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
        throw failure('AGENT_CONNECTION_INVALID', 400, '模型目录刷新请求无效。');
      }
      const previous = await document();
      const existing = previous.connections.find(item => item.id === id);
      if (!existing) throw failure('AGENT_CONNECTION_NOT_FOUND', 404, '服务商连接不存在，请重新选择。');
      const models = await discover({ providerId: existing.providerId, apiKey: existing.apiKey, baseUrl: existing.baseUrl });
      const connection = normalizeAgentConnectionRecord({ ...existing, models, lastCheckedAt: now() });
      return persist(previous, connection);
    });
  };
  return { read, connect, refresh };
};
