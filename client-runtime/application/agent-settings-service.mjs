import { normalizeAgentSettings } from '../agent-settings.mjs';

const failure = (code, status, message) => Object.assign(new Error(message), { code, status });
const fields = ['mode', 'claudeModel', 'codexModel', 'codexReasoningEffort', 'connectionId'];

export const createAgentSettingsService = ({ store, effective, disabledReason = null,
  readRuntime, readTasks, beginApplication, discoverBackends } = {}) => {
  if (typeof store?.read !== 'function' || typeof store?.write !== 'function'
    || typeof effective?.mode !== 'string' || discoverBackends !== undefined && typeof discoverBackends !== 'function') throw new TypeError('Agent settings require storage and effective configuration.');
  const defaults = normalizeAgentSettings({ ...effective,
    mode: ['claude-code', 'codex-cli'].includes(effective.mode) ? effective.mode : 'claude-code' });
  const active = Object.freeze({ ...defaults, mode: effective.mode });
  const project = (document, backends) => {
    const settings = { ...(document?.settings || defaults) };
    return {
      settings, revision: document?.revision || 0, effective: { ...active },
      restartRequired: disabledReason === null && fields.some(field => settings[field] !== active[field]),
      editable: disabledReason === null, disabledReason,
      ...(discoverBackends ? { backends: backends.map(item => ({ ...item })) } : {}),
    };
  };
  const read = async () => project(disabledReason === null ? await store.read() : null, discoverBackends ? await discoverBackends() : undefined);
  let saveChain = Promise.resolve();
  const saveOne = async body => {
    if (disabledReason !== null) throw failure('AGENT_SETTINGS_READ_ONLY', 403, '当前运行的 Agent 设置只读。');
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).length !== 2 || !Object.hasOwn(body, 'settings')
      || !Object.hasOwn(body, 'expectedRevision') || !Number.isSafeInteger(body.expectedRevision)
      || body.expectedRevision < 0) throw failure('AGENT_SETTINGS_INVALID', 400, 'Agent 设置提交格式无效。');
    const settings = normalizeAgentSettings(body.settings);
    const previous = await store.read();
    const revision = previous?.revision || 0;
    if (body.expectedRevision !== revision) {
      throw failure('AGENT_SETTINGS_REVISION_CONFLICT', 409, 'Agent 设置已更新，请重新加载后再保存。');
    }
    if (revision === Number.MAX_SAFE_INTEGER) {
      throw failure('AGENT_SETTINGS_REVISION_EXHAUSTED', 409, 'Agent 设置版本无法继续递增。');
    }
    const backends = discoverBackends ? await discoverBackends() : undefined;
    if (discoverBackends && settings.mode !== (previous?.settings || defaults).mode
      && !backends.some(item => item.id === settings.mode && item.available)) {
      throw failure('AGENT_BACKEND_UNAVAILABLE', 400, '所选 Agent 后端在本机不可用，请安装或修正入口后再切换。');
    }
    const document = { schemaVersion: 1, revision: revision + 1, settings };
    await store.write(document);
    return project(document, backends);
  };
  const save = body => {
    const operation = saveChain.then(() => saveOne(body));
    saveChain = operation.catch(() => {});
    return operation;
  };
  const prepareApplication = async (body = {}) => {
    if (disabledReason !== null) throw failure('AGENT_SETTINGS_READ_ONLY', 403, '当前运行的 Agent 设置只读。');
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
      throw failure('AGENT_SETTINGS_INVALID', 400, '应用配置请求无效。');
    }
    if (![readRuntime, readTasks, beginApplication].every(port => typeof port === 'function')) {
      throw failure('AGENT_SETTINGS_APPLY_UNAVAILABLE', 503, '当前运行实例不支持自动应用，请退出后重开。');
    }
    const state = await readRuntime(), tasks = await readTasks();
    // An empty Runtime can be restarted without interrupting any Mission or
    // historical recovery. Existing Missions retain explicit restart semantics.
    if (!Array.isArray(state?.missions) || !Array.isArray(tasks) || !state.agent
      || state.missions.length || tasks.length || state.activeMissionId
      || [state.agent, state.research, state.materializer, state.iteration].some(port => port?.runId)) {
      return { ready: false, pendingReason: '已有任务记录或执行资源，配置已保存，退出后重开生效。' };
    }
    await beginApplication();
    return { ready: true };
  };
  return { read, save, prepareApplication };
};
