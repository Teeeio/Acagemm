export const createMissionControlRoutes = ({ json, readJson, missionControl }) => {
  if (typeof json !== 'function' || typeof readJson !== 'function' || !missionControl) throw new TypeError('Mission control routes require json, readJson, and missionControl dependencies.');
  return async ({ request, response, url }) => {
    const retireMatch = url.pathname.match(/^\/api\/missions\/([^/]+)\/runs\/([^/]+)\/retire-execution$/);
    if (request.method === 'POST' && retireMatch) {
      const outcome = await missionControl.retireExecution(decodeURIComponent(retireMatch[1]), decodeURIComponent(retireMatch[2]), await readJson(request));
      json(response, outcome.statusCode, { state: outcome.state, result: outcome.result });
      return true;
    }
    const recoveryMatch = url.pathname.match(/^\/api\/missions\/([^/]+)\/runs\/([^/]+)\/local-host-recovery$/);
    if (request.method === 'POST' && recoveryMatch) {
      const outcome = await missionControl.localHostRecovery(decodeURIComponent(recoveryMatch[1]), decodeURIComponent(recoveryMatch[2]), await readJson(request));
      json(response, outcome.statusCode, { state: outcome.state, result: outcome.result });
      return true;
    }
    const cancelMatch = url.pathname.match(/^\/api\/missions\/([^/]+)\/runs\/([^/]+)\/cancel$/);
    if (request.method === 'POST' && cancelMatch) {
      const outcome = await missionControl.cancelRun(decodeURIComponent(cancelMatch[1]), decodeURIComponent(cancelMatch[2]));
      json(response, 202, outcome);
      return true;
    }
    if (request.method === 'POST' && url.pathname === '/api/actions/human-feedback') {
      const outcome = await missionControl.addHumanFeedback(await readJson(request));
      json(response, outcome.statusCode, outcome.payload || { state: outcome.state, feedback: outcome.feedback });
      return true;
    }
    const stopMatch = url.pathname.match(/^\/api\/missions\/([^/]+)\/stop$/);
    if (request.method === 'POST' && stopMatch) {
      const missionId = decodeURIComponent(stopMatch[1]);
      const body = await readJson(request);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
        json(response, 400, { error: 'Mission stop accepts an empty JSON object only.', code: 'MISSION_STOP_BODY_INVALID' });
        return true;
      }
      const outcome = await missionControl.stopMission(missionId);
      json(response, outcome.statusCode, outcome.payload || { state: outcome.state, resourceRelease: outcome.resourceRelease });
      return true;
    }
    if (request.method === 'POST' && url.pathname === '/api/actions/stop-mission') {
      const outcome = await missionControl.stopMission();
      json(response, outcome.statusCode, outcome.payload || { state: outcome.state });
      return true;
    }
    return false;
  };
};
