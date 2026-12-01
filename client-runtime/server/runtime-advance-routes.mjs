export const createRuntimeAdvanceRoutes = ({ json, readJson = async () => ({}), advanceRuntime }) => async ({ request, response, url }) => {
  if (request.method !== 'POST' || url.pathname !== '/api/runtime/advance') return false;
  const body = await readJson(request);
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => key !== 'observeOnly')
    || (body.observeOnly !== undefined && typeof body.observeOnly !== 'boolean')) {
    json(response, 400, { error: 'Runtime advance accepts only an optional boolean observeOnly.', code: 'RUNTIME_ADVANCE_INPUT_INVALID' });
    return true;
  }
  json(response, 200, { state: await advanceRuntime({ observeOnly: body.observeOnly === true }) });
  return true;
};
