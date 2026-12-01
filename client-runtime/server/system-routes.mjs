export const createSystemRoutes = ({ json, describeRuntime, testBackend, readJson, targetQualification = null }) => {
  if (typeof json !== 'function' || typeof describeRuntime !== 'function') {
    throw new TypeError('System routes require json and describeRuntime dependencies.');
  }
  if (targetQualification && (typeof readJson !== 'function' || typeof targetQualification.qualify !== 'function')) throw new TypeError('Target qualification routes require body and application ports.');

  return async ({ request, response, url }) => {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, { Allow: 'GET,POST,PATCH,DELETE,OPTIONS' });
      response.end();
      return true;
    }
    if (targetQualification && request.method === 'POST' && url.pathname === '/api/runtime/target/preflight') {
      json(response, 200, { targetQualification: await targetQualification.qualify(await readJson(request)) });
      return true;
    }
    if (request.method === 'GET' && url.pathname === '/api/health') {
      json(response, 200, {
        status: 'ok',
        service: 'operator-studio-client-runtime',
        persistence: 'local-disk',
        runtime: await describeRuntime(),
        testBackend,
        time: new Date().toISOString(),
      });
      return true;
    }
    if (request.method === 'GET' && url.pathname === '/api/runtime') {
      json(response, 200, { runtime: await describeRuntime(), testBackend });
      return true;
    }
    return false;
  };
};
