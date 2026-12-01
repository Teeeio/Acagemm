export const createAgentConnectionsRoutes = ({ json, readJson, agentConnections } = {}) => {
  if (typeof json !== 'function' || typeof readJson !== 'function' || typeof agentConnections?.read !== 'function'
    || typeof agentConnections?.connect !== 'function' || typeof agentConnections?.refresh !== 'function') {
    throw new TypeError('Agent connection routes require response, body and application ports.');
  }
  return async ({ request, response, url }) => {
    if (url.pathname === '/api/agent-connections' && request.method === 'GET') {
      json(response, 200, { agentConnections: await agentConnections.read() });
      return true;
    }
    if (url.pathname === '/api/agent-connections/connect' && request.method === 'POST') {
      json(response, 200, { connection: await agentConnections.connect(await readJson(request)) });
      return true;
    }
    const match = /^\/api\/agent-connections\/([^/]+)\/models$/.exec(url.pathname);
    if (match && request.method === 'POST') {
      let id;
      try { id = decodeURIComponent(match[1]); }
      catch { throw Object.assign(new Error('服务商连接标识无效。'), { code: 'AGENT_CONNECTION_INVALID', status: 400 }); }
      json(response, 200, { connection: await agentConnections.refresh(id, await readJson(request)) });
      return true;
    }
    return false;
  };
};
