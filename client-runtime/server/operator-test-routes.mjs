export const createOperatorTestRoutes = ({ json, operatorTests, readJson } = {}) => {
  if (typeof json !== 'function' || !operatorTests) throw new TypeError('Operator test routes require json and operatorTests dependencies.');
  return async ({ request, response, url }) => {
    if (request.method === 'POST' && ['/api/operator-tests/analysis', '/api/operator-tests/analysis/status'].includes(url.pathname)) {
      if (typeof readJson !== 'function') throw new TypeError('Analysis routes require a bounded JSON body reader.');
      const body = await readJson(request);
      const statusQuery = url.pathname.endsWith('/status');
      const result = await operatorTests[statusQuery ? 'getAnalysis' : 'requestAnalysis'](body);
      json(response, statusQuery ? 200 : 202, result);
      return true;
    }
    if (request.method === 'GET' && url.pathname === '/api/operator-tests') {
      json(response, 200, await operatorTests.list());
      return true;
    }
    const cancelMatch = url.pathname.match(/^\/api\/operator-tests\/([^/]+)\/cancel$/);
    if (request.method === 'POST' && cancelMatch) {
      json(response, 200, { task: await operatorTests.cancel(decodeURIComponent(cancelMatch[1])) });
      return true;
    }
    const taskMatch = url.pathname.match(/^\/api\/operator-tests\/([^/]+)$/);
    if (request.method === 'GET' && taskMatch) {
      json(response, 200, { task: await operatorTests.get(decodeURIComponent(taskMatch[1])) });
      return true;
    }
    return false;
  };
};
