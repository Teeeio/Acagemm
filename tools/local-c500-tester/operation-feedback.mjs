// Client feedback only. These helpers never change workflow or execution state.
import { stripVTControlCharacters } from 'node:util';
import path from 'node:path';

export const feedbackText = value => stripVTControlCharacters(String(value ?? '')).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
const errorSummaryLabels = Object.freeze({ LOCAL_C500_PREFLIGHT_FAILED: '启动检查未通过' });
export const operationErrorMessage = error => [Object.hasOwn(errorSummaryLabels, error?.code) ? errorSummaryLabels[error.code] : feedbackText(error?.code), feedbackText(error?.message || '操作失败')].filter(Boolean).join(' · ');

const detailKeys = new Set(['code', 'message', 'detail', 'reason', 'nextAction', 'action', 'status', 'ready', 'confirmed',
  'phase', 'role', 'source', 'exitCode', 'quarantined', 'blocked', 'missionId', 'runId', 'kind', 'id', 'resourceId', 'path', 'deadline', 'deadlineAt', 'expiresAt']);
const detailLines = (object, label = '', depth = 0) => {
  if (!object || typeof object !== 'object' || depth > 6) return [];
  return Object.entries(object).flatMap(([key, value]) => {
    // Only diagnostic fields are displayed. Arbitrary request/configuration data
    // and credentials are never copied into this detail screen.
    if (/token|secret|credential|password|api.?key|authorization|environment/i.test(key)) return [];
    const name = label ? `${label}.${key}` : key;
    if (value && typeof value === 'object') return detailLines(value, name, depth + 1);
    return detailKeys.has(key) && value != null ? [`${name}: ${feedbackText(value)}`] : [];
  });
};

export const operationErrorLines = error => error ? [
  [feedbackText(error.code), feedbackText(error.message || '操作失败')].filter(Boolean).join(' · '),
  ...(error.status ? [`HTTP ${error.status}`] : []),
  ...detailLines(error.details),
] : [];

// Export services return a completed absolute location. Keep this presentation
// separate from state receipts so reading it never alters the original result.
export const operationExportLines = (label, result = {}) => {
  if (!String(label).startsWith('导出')) return null;
  const location = result.path;
  const unconfirmed = result.ok === false || result.success === false
    || (result.status && !['completed', 'complete', 'succeeded', 'success', 'ok'].includes(result.status));
  if (unconfirmed || typeof location !== 'string' || !location.trim()
    || !(path.isAbsolute(location) || path.win32.isAbsolute(location))) {
    return [`${label}未确认`, '未收到已完成导出的绝对路径，请查看原操作回执。'];
  }
  return [`${label}成功`, `导出位置：${feedbackText(location)}`];
};

export const doctorFeedbackLines = doctor => [
  ...(typeof doctor?.ready === 'boolean' ? [`正式启动准入：${doctor.ready ? '就绪' : '未通过'}`] : []),
  `运行时 ${doctor?.runtime?.runtime?.mode || '未知'} · 后端 ${doctor?.runtime?.testBackend?.kind || '未知'}`,
  ...(doctor?.agentPreflight ? [
    `生成准入：${doctor.agentPreflight.ready === true ? '就绪' : '未就绪'}`,
    ...detailLines(doctor.agentPreflight),
  ] : ['生成准入：未查询，硬件检查不能代替 Agent 准入']),
  ...Object.entries(doctor?.checks || {}).flatMap(([key, check]) => [
    `${key}: ${check?.status || '未知'}${check?.detail ? ` · ${feedbackText(check.detail)}` : ''}`,
    ...detailLines(check, key),
  ]),
  ...operationErrorLines(doctor?.error),
  '本页为显式诊断结果；就绪不代表任务已启动或测试通过。',
];

// Keep the existing exception contract for non-TUI callers. A failed /runs
// must still throw, but its already committed /missions receipt is recoverable.
export const attachSavedMission = (error, receipt) => {
  if (receipt?.missionId && receipt.state?.activeMissionId === receipt.missionId) error.savedMission = receipt;
  return error;
};
