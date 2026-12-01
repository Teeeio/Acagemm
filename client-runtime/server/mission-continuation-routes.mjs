export const createMissionContinuationRoutes = ({ json, readJson, continuations }) => async ({ request, response, url }) => {
  const match = url.pathname.match(/^\/api\/missions\/([^/]+)\/continuations$/u);
  if (request.method !== 'POST' || !match) return false;
  const result = await continuations.create(decodeURIComponent(match[1]), await readJson(request));
  if (result.status === 'conflict') json(response, 409, { code: 'STATE_VERSION_CONFLICT', error: '状态已变更，请刷新后重试。', retryable: true });
  else json(response, 201, { state: result.state, ...result.result,
    ...(result.status === 'skipped_idempotent' ? { idempotent: true } : {}) });
  return true;
};
