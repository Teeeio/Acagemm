import { AsyncLocalStorage } from 'node:async_hooks';

// Infrastructure adapter under the existing State Repository writer lock.
// Persist the global state, but return the command owner's view to its caller.
export const createMissionRuntimeScope = ({ missionState, persistState }) => {
  if (!missionState?.createMissionRuntimeView || !missionState?.mergeMissionRuntimeView || typeof persistState !== 'function') throw new TypeError('Mission scope requires view/merge and persistence ports.');
  const storage = new AsyncLocalStorage();
  const conflict = () => Object.assign(new Error('Mission execution scope is closed or has a different owner.'), { code: 'MISSION_RUNTIME_SCOPE_INVALID' });
  const merge = (context, view) => {
    if (context.closed || view.activeMissionId !== context.missionId) throw conflict();
    return missionState.mergeMissionRuntimeView(context.current, view);
  };
  const persist = async view => {
    const context = storage.getStore();
    if (!context) return persistState(view);
    context.current = await persistState(merge(context, view));
    return missionState.createMissionRuntimeView(context.current, context.missionId);
  };
  const run = async ({ state, missionId }, operation) => {
    if (storage.getStore()) throw conflict();
    const context = { current: state, missionId, closed: false };
    try {
      return await storage.run(context, async () => {
        const result = await operation(missionState.createMissionRuntimeView(state, missionId));
        return { ...result, state: merge(context, result.state) };
      });
    } finally { context.closed = true; }
  };
  const current = () => {
    const context = storage.getStore();
    if (!context) return null;
    if (context.closed) throw conflict();
    return missionState.createMissionRuntimeView(context.current, context.missionId);
  };
  return Object.freeze({ run, persist, current });
};
