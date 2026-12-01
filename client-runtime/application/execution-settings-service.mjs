import { normalizeExecutionSettings } from '../execution-settings.mjs';
import { normalizeOperatorLanguage } from '../operator-language.mjs';

const fail = (code, message, status = 409, details = {}) => Object.assign(new Error(message), { code, message, status, details, retryable: false });
const exact = (body, fields) => body && typeof body === 'object' && !Array.isArray(body)
  && Object.keys(body).length === fields.length && fields.every(field => Object.hasOwn(body, field));

export const createExecutionSettingsService = ({ store, effective, disabledReason = null, inspect: inspectEnvironment,
  discover = async () => [], detectDevice = async () => ({ available: false, devices: [], reason: '尚未配置 NVIDIA 设备元数据检查。', metadataOnly: true }), capabilities = {}, applySettings = null } = {}) => {
  if (![store?.read, store?.write, inspectEnvironment, discover, detectDevice].every(port => typeof port === 'function') || !effective
      || applySettings !== null && typeof applySettings !== 'function')
    throw new TypeError('Execution settings require storage, effective configuration and metadata/application ports.');
  const defaults = normalizeExecutionSettings({ backendId: effective.backendId, pythonExecutable: effective.pythonExecutable || '' });
  let active = Object.freeze({ ...defaults, hardwareDisabled: effective.hardwareDisabled === true,
    configurationDigest: effective.configurationDigest || null });
  let pendingReason = null;
  const pending = settings => settings.backendId !== active.backendId || settings.pythonExecutable !== active.pythonExecutable;
  const project = async (document, inspection = null) => {
    const settings = { ...(document?.settings || defaults) };
    return { settings, revision: document?.revision || 0, effective: { ...active },
      editable: disabledReason === null, disabledReason, restartRequired: !applySettings && disabledReason === null && pending(settings),
      ...(applySettings ? { hotApplySupported: true, application: { status: pending(settings) ? 'pending' : 'applied', reason: pending(settings) ? pendingReason : null } } : {}),
      candidates: await discover(), capabilities: { ...capabilities, hardwareDisabled: active.hardwareDisabled,
        disabledReason: active.hardwareDisabled ? '当前运行环境禁用硬件执行；请退出旧窗口，用新版 start.cmd 重开并检查执行设置。' : capabilities.disabledReason || null },
      inspection };
  };
  const read = async () => project(disabledReason === null ? await store.read() : null);
  const inspect = async body => {
    if (!exact(body, ['pythonExecutable'])) throw fail('EXECUTION_SETTINGS_INVALID', '检查请求必须包含 Python 解释器路径。', 400);
    const settings = normalizeExecutionSettings({ backendId: 'generate-only', pythonExecutable: body.pythonExecutable });
    return inspectEnvironment({ pythonExecutable: settings.pythonExecutable });
  };
  const discoverBackends = async body => {
    if (!exact(body, ['pythonExecutable']) || typeof body.pythonExecutable !== 'string')
      throw fail('EXECUTION_SETTINGS_INVALID', '发现请求必须包含 Python 解释器路径。', 400);
    const settings = normalizeExecutionSettings({ backendId: 'generate-only', pythonExecutable: body.pythonExecutable });
    const discovered = await discover({ pythonExecutable: settings.pythonExecutable });
    const current = settings.pythonExecutable && !discovered.some(item => item.label === '当前选择')
      ? [{ label: '当前选择', pythonExecutable: settings.pythonExecutable }] : [];
    const candidates = [], seen = new Set();
    let truncated = false;
    for (const item of [...current, ...discovered]) {
      const key = /^[A-Za-z]:[\\/]/u.test(item.pythonExecutable)
        ? item.pythonExecutable.replace(/\\/gu, '/').toLowerCase() : item.pythonExecutable;
      if (seen.has(key)) continue;
      seen.add(key);
      if (candidates.length === 8) { truncated = true; break; }
      candidates.push(item);
    }
    const [device, inspected] = await Promise.all([detectDevice(), Promise.all(candidates.map(async candidate => ({
      ...candidate, inspection: await inspectEnvironment({ pythonExecutable: candidate.pythonExecutable }) })))]);
    const environments = inspected.map(candidate => {
      const inspection = candidate.inspection;
      const reason = active.hardwareDisabled ? '当前运行环境禁用硬件执行。'
        : !device.available ? device.reason
          : inspection.error || !inspection.pythonExecutable ? 'Python 元数据检查未通过，请检查解释器路径和环境。'
            : !inspection.torch?.installed ? '该 Python 尚未安装 PyTorch。'
              : !inspection.torch.cudaBuild ? '该 Python 使用 CPU-only PyTorch，不能执行本机 GPU 测试。' : null;
      return { ...candidate, available: reason === null, reason };
    });
    const recommended = environments.find(candidate => candidate.available);
    const reason = active.hardwareDisabled ? '当前运行环境禁用硬件执行。'
      : !device.available ? device.reason
        : !environments.length ? '未找到 Python 环境；请选择带 CUDA 版 PyTorch 的解释器。'
          : !recommended ? environments.some(candidate => candidate.inspection.torch?.installed && !candidate.inspection.torch.cudaBuild)
            ? '仅发现 CPU-only PyTorch；请选择带 CUDA 版 PyTorch 的解释器。'
            : '未找到可读取且带 CUDA 版 PyTorch 的 Python 环境。' : null;
    return { schemaVersion: 1, checkedAt: new Date().toISOString(), metadataOnly: true,
      backends: [
        { backendId: 'generate-only', label: '仅生成候选', available: true, pythonExecutable: '', reason: null },
        { backendId: 'local-shared-gpu', label: '本机 NVIDIA GPU', available: Boolean(recommended), pythonExecutable: recommended?.pythonExecutable || '', reason },
      ], environments, device, truncated };
  };
  const requireCuda = inspection => {
    if (!inspection || inspection.error || !inspection.pythonExecutable)
      throw fail('EXECUTION_PYTHON_UNAVAILABLE', '所选 Python 无法读取；请在执行环境中选择解释器。', 409, { inspection });
    if (inspection.torch?.installed !== true || inspection.torch?.cudaBuild !== true)
      throw fail('EXECUTION_TORCH_CUDA_REQUIRED', `所选 Python 使用 ${inspection.torch?.version || '未安装 PyTorch'}，没有 CUDA 构建；请选择 GPU 版 PyTorch 环境。`, 409, { inspection });
  };
  const saveOne = async body => {
    if (disabledReason !== null) throw fail('EXECUTION_SETTINGS_READ_ONLY', disabledReason, 403);
    if (!exact(body, ['settings', 'expectedRevision']) || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0)
      throw fail('EXECUTION_SETTINGS_INVALID', '执行环境设置提交格式无效。', 400);
    let settings = normalizeExecutionSettings(body.settings);
    const previous = await store.read(), revision = previous?.revision || 0;
    if (revision !== body.expectedRevision) throw fail('EXECUTION_SETTINGS_REVISION_CONFLICT', '执行环境已更新，请重新读取后保存。');
    if (revision === Number.MAX_SAFE_INTEGER) throw fail('EXECUTION_SETTINGS_REVISION_EXHAUSTED', '执行环境版本已达上限。');
    let inspection = null;
    if (settings.backendId === 'local-shared-gpu') {
      if (active.hardwareDisabled) throw fail('EXECUTION_HARDWARE_DISABLED', '当前运行环境禁用硬件执行；请退出旧窗口，用新版 start.cmd 重开后配置本机 GPU。');
      inspection = await inspectEnvironment({ pythonExecutable: settings.pythonExecutable });
      requireCuda(inspection);
      settings = normalizeExecutionSettings({ ...settings, pythonExecutable: inspection.pythonExecutable });
    }
    const document = { schemaVersion: 1, revision: revision + 1, settings };
    await store.write(document);
    if (applySettings) {
      const application = await applySettings(settings);
      if (application.applied) {
        active = Object.freeze({ ...application.effective });
        pendingReason = null;
      } else pendingReason = application.reason ?? null;
    }
    return project(document, inspection);
  };
  let saveChain = Promise.resolve();
  const save = body => {
    const next = saveChain.then(() => saveOne(body)); saveChain = next.catch(() => {}); return next;
  };
  const assertForMission = async mission => {
    if (mission?.executionMode === 'generate-only') return;
    if (active.hardwareDisabled) throw fail('EXECUTION_HARDWARE_DISABLED', '当前运行环境禁用硬件执行；请退出旧窗口，用新版 start.cmd 重开并检查执行设置。');
    if (!applySettings && active.backendId === 'generate-only') throw fail('EXECUTION_BACKEND_GENERATION_ONLY', '当前执行环境只生成候选；本地迭代需在设置中配置 NVIDIA GPU 后端并重开。');
    const document = disabledReason === null ? await store.read() : null;
    if (document && pending(document.settings)) throw applySettings
      ? fail('EXECUTION_CONFIGURATION_PENDING_APPLY', `目标后端 ${document.settings.backendId} 的执行配置已保存，等待该后端空闲并确认资源释放后应用；不会使用旧 Python 启动任务。`)
      : fail('EXECUTION_CONFIGURATION_PENDING_RESTART', '执行环境已保存但尚未生效，请退出后重开；不会使用旧 Python 启动任务。');
    if (active.backendId === 'generate-only') throw fail('EXECUTION_BACKEND_GENERATION_ONLY', '当前执行环境只生成候选；本地迭代需在设置中配置 NVIDIA GPU 后端。');
    const language = normalizeOperatorLanguage(mission?.implementation).id;
    if (Array.isArray(capabilities.implementedLanguages) && !capabilities.implementedLanguages.includes(language))
      throw fail('EXECUTION_LANGUAGE_UNSUPPORTED', '当前后端没有实现此任务语言，请在执行环境中查看语言支持。');
    const inspection = await inspectEnvironment({ pythonExecutable: active.pythonExecutable });
    requireCuda(inspection);
    if (language === 'triton' && (inspection.triton?.installed !== true || inspection.compiler?.available !== true))
      throw fail('EXECUTION_TRITON_UNAVAILABLE', '所选 Python 缺少 Triton 或主机编译器；不会启动参考 Agent。', 409, { inspection });
    return inspection; // Metadata is admission only; caller still qualifies the device.
  };
  return Object.freeze({ read, save, inspect, discoverBackends, assertForMission });
};
