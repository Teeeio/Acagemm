export const createReferencePreparationRoutes = ({ json, readJson, referencePreparation }) => {
  if (typeof json !== 'function' || typeof readJson !== 'function'
    || typeof referencePreparation?.prepare !== 'function' || typeof referencePreparation?.confirm !== 'function') {
    throw new TypeError('Reference preparation routes require transport and application service ports.');
  }
  return async ({ request, response, url }) => {
    const match = /^\/api\/missions\/([^/]+)\/reference\/(prepare|confirm|revalidate)$/.exec(url.pathname);
    if (request.method !== 'POST' || !match) return false;
    const missionId = decodeURIComponent(match[1]);
    const result = await referencePreparation[match[2]](missionId, await readJson(request));
    if (result.status === 'conflict') {
      json(response, 409, { error: '状态已变更，请刷新后重试。', code: 'STATE_VERSION_CONFLICT', retryable: true });
      return true;
    }
    const repeated = result.status === 'skipped_idempotent' ? { idempotent: true } : {};
    if (match[2] === 'revalidate') {
      json(response, 200, { state: result.state, materializer: result.state.baseline?.materializer,
        runId: result.result?.runId, revalidated: true });
      return true;
    }
    json(response, match[2] === 'prepare' ? 202 : 200, match[2] === 'prepare'
      ? { state: result.state, materializer: result.state.baseline?.materializer, runId: result.result?.runId, ...repeated }
      : { state: result.state, baseline: result.state.baseline, semanticSnapshot: result.snapshot, ...repeated });
    return true;
  };
};
