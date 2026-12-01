import { operationExportLines } from './operation-feedback.mjs';

const visibleSnapshot = (snapshot = {}) => ({
  state: snapshot.state || {},
  mission: snapshot.mission || null,
  health: snapshot.health ? { ...snapshot.health, time: undefined } : {},
  tasks: snapshot.tasks || [],
});

export const snapshotFingerprint = (snapshot) => JSON.stringify(visibleSnapshot(snapshot));

export const reconcileTuiSnapshot = (current, next) => {
  const currentVersion = Number(current?.state?.stateVersion || 0);
  const nextVersion = Number(next?.state?.stateVersion || 0);
  const currentMissionId = current?.state?.activeMissionId || current?.mission?.id || null;
  const nextMissionId = next?.state?.activeMissionId || next?.mission?.id || null;
  if ((currentVersion > 0 && nextVersion > 0 && nextVersion < currentVersion)
    || (currentVersion > 0 && nextVersion > 0 && nextVersion === currentVersion && currentMissionId !== nextMissionId)) return current;
  return snapshotFingerprint(current) === snapshotFingerprint(next) ? current : next;
};

export const reconcileOperationSnapshot = (current, result) => {
  const state = result?.state;
  if (!state || typeof state !== 'object') return current;
  const mission = state.missions?.find((item) => item.id === state.activeMissionId) || null;
  const previousMissionId = current?.state?.activeMissionId || current?.mission?.id || null;
  const missionChanged = Boolean(previousMissionId && state.activeMissionId && previousMissionId !== state.activeMissionId);
  return { ...(current || {}), state, mission, tasks: missionChanged ? [] : (current?.tasks || []) };
};

export const formatOperationResultMessage = (label, result = {}) => {
  const exportLines = operationExportLines(label, result);
  if (exportLines) return exportLines.join(' · ') + (exportLines[0].endsWith('成功') ? ' · [H] 完整路径' : '');
  if (result.preparingReference === true || result.revalidatingReference === true) {
    const mission = result.mission || result.state?.missions?.find(item => item.id === result.state.activeMissionId);
    const materializer = result.state?.baseline?.materializer || mission?.baseline?.materializer || {};
    const preparation = materializer.preparation;
    const continuation = preparation?.continuation;
    const action = result.revalidatingReference ? '已有参考复核' : '参考准备';
    if (['failed', 'cancelled', 'timed_out'].includes(materializer.status)) {
      return `${action}未通过${materializer.error?.code ? ` · ${materializer.error.code}` : ''}${materializer.error?.message ? `：${materializer.error.message}` : ''} · 候选尚未生成`;
    }
    if (continuation?.status === 'failed') return `参考续接未通过 · ${continuation.error?.code || 'REFERENCE_CONTINUATION_FAILED'} · [H] 查看原因 · 原参考已保留`;
    if (continuation?.status === 'started' || result.state?.agent?.runId) return '参考合同已校验并绑定 · 已沿原流程继续';
    const automatic = preparation?.binding?.continueOnReady === true && ['pending', 'attempted'].includes(continuation?.status);
    if (materializer.status === 'completed' && typeof materializer.result?.runPy === 'string' && materializer.result.runPy.trim()) {
      return materializer.resourceRelease?.confirmed === true
        ? automatic ? '参考已生成 · 校验冻结合同后自动继续' : '参考已就绪 · [Space] 校验后继续 · [V] 可选查看'
        : '参考已生成 · 等待执行资源确认释放';
    }
    return `${action}请求已提交 · ${materializer.phase || '正在准备参考'}${automatic ? ' · 合同校验通过后自动继续' : ''}`;
  }
  if (label !== 'Resume mission') return `${label}: completed${result?.runId ? ` (${result.runId})` : ''}`;
  const state = result?.state || {};
  const loopStatus = state.iterationStats?.loopStatus || null;
  const reason = state.iterationStats?.loopStatusReason || null;
  if (state.missionPaused === true || ['stopped', 'paused_budget'].includes(loopStatus)) {
    return `Resume mission: still paused${reason ? ` (${reason})` : ''}`;
  }
  if (loopStatus === 'needs_human') return `Resume mission: still blocked${reason ? ` (${reason})` : ''}`;
  if (loopStatus === 'completed' || state.stage === 'published') return 'Resume mission: mission already completed';
  return `Resume mission: ${loopStatus || 'running'}`;
};

export const createLatestRefreshGate = () => {
  let requested = 0;
  return {
    begin() {
      requested += 1;
      return requested;
    },
    isLatest(requestId) {
      return requestId === requested;
    },
  };
};
