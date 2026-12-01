export const createAgentSettingsRoutes = ({ json, readJson, agentSettings } = {}) => {
  if (typeof json !== 'function' || typeof readJson !== 'function'
    || typeof agentSettings?.read !== 'function' || typeof agentSettings?.save !== 'function') {
    throw new TypeError('Agent settings routes require response, body and application ports.');
  }
  return async ({ request, response, url }) => {
    if (url.pathname === '/api/agent-settings/apply-admission' && request.method === 'POST') {
      json(response, 200, { application: await agentSettings.prepareApplication(await readJson(request)) });
      return true;
    }
    if (url.pathname !== '/api/agent-settings') return false;
    if (request.method === 'GET') {
      json(response, 200, { agentSettings: await agentSettings.read() });
      return true;
    }
    if (request.method === 'PATCH') {
      json(response, 200, { agentSettings: await agentSettings.save(await readJson(request)) });
      return true;
    }
    return false;
  };
};
