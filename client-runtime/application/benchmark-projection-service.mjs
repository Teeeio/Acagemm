export const createBenchmarkProjectionService = ({ operatorTestQueue, testServiceClient, applyOperatorTestSnapshot, artifactDirForMission, mkdir, writeFile, path, collectExperience, preflightExperience }) => {
  const collectTerminal = async state => {
    const mission = state.missions.find((item) => item.id === state.activeMissionId) || {};
        try {
          if (typeof preflightExperience === 'function') await preflightExperience({ state, mission });
          await collectExperience({ state, mission });
        }
        catch (error) {
          state.iterationStats = { ...(state.iterationStats || {}), experienceCollection: {
            ...(state.iterationStats?.experienceCollection || {}), status: 'failed',
            error: { code: error.code || 'ROUND_EXPERIENCE_FAILED', message: error.message, effectUnknown: Boolean(error.effectUnknown) },
          } };
        }
    state.benchmark.experienceCollectionPending = false;
  };
  const project = async ({ state, allowCollection = true }) => {
    if (state.benchmark?.status !== 'running' || !state.benchmark?.testTaskId) {
      if (allowCollection && state.benchmark?.experienceCollectionPending === true
        && ['complete', 'failed', 'cancelled'].includes(state.benchmark.status)) {
        await collectTerminal(state); return { changed: true, state };
      }
      return { changed: false, state };
    }
    const before = JSON.stringify(state.benchmark);
    try {
      let snapshot;
      try { snapshot = await operatorTestQueue.get(state.benchmark.testTaskId); }
      catch (error) { if (error.code !== 'OPERATOR_TEST_QUEUE_NOT_FOUND') throw error; snapshot = await testServiceClient.get(state.benchmark.testTaskId); }
      applyOperatorTestSnapshot(state, snapshot);
      if (!state.agentDirectedEvidence && typeof collectExperience === 'function' && ['complete', 'failed', 'cancelled'].includes(state.benchmark?.status)) {
        if (allowCollection) await collectTerminal(state);
        else state.benchmark.experienceCollectionPending = true;
      }
      if (state.benchmark?.status === 'complete' && state.benchmark?.result) {
        const mission = state.missions.find((item) => item.id === state.activeMissionId) || {};
        const missionRoot = artifactDirForMission(state.activeMissionId, mission.repository, mission.projectRoot);
        const root = state.agentDirectedEvidence
          ? path.join(missionRoot, 'candidate-tests', state.agentDirectedEvidence.manifestDigest.replace(/^sha256:/, ''), snapshot.taskId)
          : missionRoot;
        await mkdir(root, { recursive: true });
        const result = state.benchmark.result;
        await Promise.all([
          writeFile(path.join(root, 'benchmark.json'), `${JSON.stringify(result.benchmark || [], null, 2)}\n`, 'utf8'),
          writeFile(path.join(root, 'tracer.json'), `${JSON.stringify(result.tracer || {}, null, 2)}\n`, 'utf8'),
          writeFile(path.join(root, 'profiler.json'), `${JSON.stringify(result.profiler || {}, null, 2)}\n`, 'utf8'),
          writeFile(path.join(root, 'test-result.json'), `${JSON.stringify({ taskId: snapshot.taskId, candidate: state.benchmark.candidate, result, completedAt: snapshot.completedAt }, null, 2)}\n`, 'utf8'),
        ]);
        state.benchmark.artifacts = { root, benchmark: path.join(root, 'benchmark.json'), tracer: path.join(root, 'tracer.json'), profiler: path.join(root, 'profiler.json') };
      }
      return { changed: before !== JSON.stringify(state.benchmark), state };
    } catch (error) {
      const serviceError = { code: error.code || 'OPERATOR_TEST_SERVICE_ERROR', message: error.message, observedAt: new Date().toISOString() };
      if (state.benchmark.lastServiceError?.code === serviceError.code) return { changed: false, state };
      state.benchmark.lastServiceError = serviceError;
      return { changed: true, state };
    }
  };
  return Object.freeze({ project });
};
