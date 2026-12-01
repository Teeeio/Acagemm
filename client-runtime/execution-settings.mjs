import path from 'node:path';

const backends = new Set(['generate-only', 'local-shared-gpu']);
const invalid = () => Object.assign(new Error('执行设置无效：请选择执行后端和独立的绝对 Python 可执行文件路径。'), { code: 'EXECUTION_SETTINGS_INVALID', status: 400 });
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const executablePath = value => {
  if (value === '') return true;
  if (value.length > 4096 || value.trim() !== value || /[\u0000-\u001f\u007f"'`|<>;$]/u.test(value)) return false;
  if (/^[A-Za-z]:[\\/]/u.test(value)) {
    const parts = value.slice(3).split(/[\\/]/u);
    return /\.exe$/iu.test(value) && !/[?:*]/u.test(value.slice(2)) && parts.every(part => part && part !== '.' && part !== '..'
      && !/[. ]$/u.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));
  }
  return path.posix.isAbsolute(value) && !value.startsWith('//') && !/[\\]/u.test(value)
    && !/(?:^|\s)--?\S/u.test(value) && value.split('/').slice(1).every(part => part && part !== '.' && part !== '..');
};

export const normalizeExecutionSettings = input => {
  if (!plain(input) || Reflect.ownKeys(input).length !== 2 || !Object.hasOwn(input, 'backendId') || !Object.hasOwn(input, 'pythonExecutable')
    || typeof input.backendId !== 'string' || !backends.has(input.backendId)
    || typeof input.pythonExecutable !== 'string' || !executablePath(input.pythonExecutable)) throw invalid();
  return { backendId: input.backendId, pythonExecutable: input.pythonExecutable };
};

export const executionSettingsFromEnvironment = (environment = {}) => {
  const backendId = backends.has(environment.OPERATOR_EXECUTION_BACKEND) ? environment.OPERATOR_EXECUTION_BACKEND
    : environment.OPERATOR_HARDWARE_DISABLED === '1' ? 'generate-only'
      : environment.OPERATOR_TEST_BACKEND === 'local-shared-gpu' ? 'local-shared-gpu' : 'generate-only';
  let pythonExecutable = '';
  const candidate = environment.OPERATOR_GPU_PYTHON || '';
  if (typeof candidate === 'string' && executablePath(candidate)) pythonExecutable = candidate;
  return normalizeExecutionSettings({ backendId, pythonExecutable });
};

export const executionSettingsDisabledReason = (environment = {}) => {
  if (environment.OPERATOR_LOCAL_C500_MOCK === '1' || environment.OPERATOR_LOCAL_C500_SIMULATION === '1'
    || environment.OPERATOR_SIMULATION === '1' || environment.OPERATOR_RUNTIME_MODE === 'reference-fixture') return '模拟运行中的执行设置只读。';
  if (environment.OPERATOR_RUNTIME_CONNECTION_MODE === 'attach-only') return '连接到固定运行实例时，执行设置只读。';
  if (environment.OPERATOR_EXPERIMENT_ROOT || environment.OPERATOR_EXPERIMENT_MANIFEST_SHA256) return '受控实验的执行设置已固定。';
  if (environment.OPERATOR_ASCEND_IN_CONTAINER_CONFIG || environment.OPERATOR_ASCEND_REMOTE_CONFIG
    || environment.OPERATOR_RETIREMENT_ONLY_CONFIG) return '固定部署或维护实例的执行设置只读。';
  if (environment.OPERATOR_LOCAL_CPU === '1' || environment.OPERATOR_MUXI_DEVICE
    || environment.OPERATOR_TEST_BACKEND && environment.OPERATOR_TEST_BACKEND !== 'local-shared-gpu') return '当前固定的非 NVIDIA 执行后端不支持在此切换。';
  return null;
};

export const applyExecutionSettingsEnvironment = (environment, input) => {
  const settings = normalizeExecutionSettings(input);
  const result = { ...environment, OPERATOR_EXECUTION_BACKEND: settings.backendId };
  if (settings.backendId === 'local-shared-gpu') result.OPERATOR_TEST_BACKEND = 'local-shared-gpu';
  if (settings.pythonExecutable) result.OPERATOR_GPU_PYTHON = settings.pythonExecutable;
  else delete result.OPERATOR_GPU_PYTHON;
  return result;
};
