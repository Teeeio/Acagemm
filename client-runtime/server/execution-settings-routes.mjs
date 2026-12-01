export const createExecutionSettingsRoutes = ({ json, readJson, executionSettings }) => {
  if (![json, readJson, executionSettings?.read, executionSettings?.save, executionSettings?.inspect, executionSettings?.discoverBackends].every(port => typeof port === 'function'))
    throw new TypeError('Execution settings routes require transport and service ports.');
  return async ({ request, response, url }) => {
    if (url.pathname === '/api/execution-settings/discover' && request.method === 'POST') {
      json(response, 200, { availability: await executionSettings.discoverBackends(await readJson(request)) }); return true;
    }
    if (url.pathname === '/api/execution-settings/inspect' && request.method === 'POST') {
      json(response, 200, { inspection: await executionSettings.inspect(await readJson(request)) }); return true;
    }
    if (url.pathname !== '/api/execution-settings') return false;
    if (request.method === 'GET') { json(response, 200, { executionSettings: await executionSettings.read() }); return true; }
    if (request.method === 'PATCH') { json(response, 200, { executionSettings: await executionSettings.save(await readJson(request)) }); return true; }
    return false;
  };
};
