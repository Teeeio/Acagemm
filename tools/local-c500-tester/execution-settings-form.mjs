import { agentConnectionInput } from './agent-connections-form.mjs';

export const executionSettingsFields = ['backendId', 'pythonExecutable', 'inspect', 'save'];
export const createExecutionSettingsState = (document = null) => ({ document,
  settings: { backendId: document?.settings?.backendId || 'generate-only', pythonExecutable: document?.settings?.pythonExecutable || '' },
  fieldIndex: 0, noteOffset: 0, inspection: null, availability: null, discoverySupported: false, message: '', error: false });
export const executionBackendOptions = state => state.discoverySupported
  ? (state.availability?.backends || [{ backendId: 'generate-only', available: true }]).filter(item => item.available)
  : [{ backendId: 'generate-only', available: true }, { backendId: 'local-shared-gpu', available: true }];
export const executionPythonOptions = state => state.discoverySupported && state.settings.backendId === 'local-shared-gpu'
  ? (state.availability?.environments || []).filter(item => item.available).map(item => item.pythonExecutable)
  : [...new Set(['', ...(state.document?.candidates || []).map(item => item.pythonExecutable), state.settings.pythonExecutable])]
  .filter(value => typeof value === 'string');
export const editExecutionSettings = (state, input, key = {}) => {
  if (key.escape) return { state, action: 'close' };
  if (key.pageDown || key.pageUp) return { state: { ...state, noteOffset: Math.max(0, state.noteOffset + (key.pageDown ? 1 : -1)) } };
  if (key.ctrl && input === 'r') return { state, action: 'reload' };
  if (key.ctrl && input === 's') return { state, action: 'save' };
  if (key.tab || key.upArrow || key.downArrow) {
    const step = key.upArrow || key.shift ? -1 : 1;
    return { state: { ...state, fieldIndex: (state.fieldIndex + step + executionSettingsFields.length) % executionSettingsFields.length } };
  }
  if (input === 'I' && executionSettingsFields[state.fieldIndex] !== 'pythonExecutable') return { state, action: 'inspect' };
  if (key.return) return { state, action: executionSettingsFields[state.fieldIndex] === 'inspect' ? 'inspect' : 'save' };
  if (state.document?.editable === false) return { state };
  const field = executionSettingsFields[state.fieldIndex], step = key.leftArrow ? -1 : key.rightArrow ? 1 : 0;
  if (field === 'backendId' && (step || input === ' ')) {
    const options = executionBackendOptions(state), at = options.findIndex(item => item.backendId === state.settings.backendId);
    if (!options.length) return { state };
    const selected = options[at < 0 ? 0 : (at + (step || 1) + options.length) % options.length];
    return { state: { ...state, settings: { ...state.settings, backendId: selected.backendId,
      ...(selected.backendId === 'local-shared-gpu' && selected.pythonExecutable ? { pythonExecutable: selected.pythonExecutable } : {}) },
      inspection: null, message: '', error: false } };
  }
  if (field === 'pythonExecutable') {
    let value = state.settings.pythonExecutable;
    if (step) {
      const options = executionPythonOptions(state), at = options.indexOf(value);
      if (!options.length) return { state };
      value = options[at < 0 ? step > 0 ? 0 : options.length - 1 : (at + step + options.length) % options.length];
    } else value = agentConnectionInput(value, input, key, 2048);
    return { state: value === state.settings.pythonExecutable ? state : { ...state,
      settings: { ...state.settings, pythonExecutable: value }, inspection: null, message: '', error: false } };
  }
  return { state };
};
