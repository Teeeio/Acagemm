import React from 'react';
import { Box, Text } from 'ink';
import { Brand, clipDisplay, KeyBar, theme } from './chrome.mjs';
import { agentConnectionText } from '../agent-connections-form.mjs';

const backendName = value => value === 'local-shared-gpu' ? '本机 NVIDIA GPU' : '仅生成候选';
export const ExecutionSettings = ({ state, busy = false, viewport = {} }) => {
  const width = Math.max(1, (viewport.columns || 80) - 2), height = Math.max(1, (viewport.rows || 30) - 2);
  const line = (text, props = {}) => React.createElement(Text, { wrap: 'truncate-end', ...props }, clipDisplay(agentConnectionText(text), width));
  const document = state.document, effective = document?.effective, availability = state.availability;
  const inspection = state.inspection || availability?.environments.find(item => item.pythonExecutable === state.settings.pythonExecutable)?.inspection;
  const rows = [
    ['backendId', `执行方式  ${backendName(state.settings.backendId)}  ←→`],
    ['pythonExecutable', `Python  ${state.settings.pythonExecutable || '自动选择'}  ←→ 候选 / 直接输入绝对路径`],
    ['inspect', state.discoverySupported ? '重新检测可用后端  Enter / I' : '检查软件环境  Enter / I（只读元数据）'],
    ['save', document?.hotApplySupported ? '保存并应用  Enter / Ctrl+S' : '保存配置  Enter / Ctrl+S（重开后生效）'],
  ];
  const notes = [
    ...(state.discoverySupported ? availability ? [
      `自动检测：${availability.backends.filter(item => item.available).map(item => item.label).join('、')}`,
      ...availability.backends.filter(item => !item.available).map(item => `${item.label}不可用：${item.reason}`),
      ...(availability.device?.devices || []).map(item => `显卡：${item.name} · 驱动 ${item.driverVersion}`),
    ] : [state.error ? '自动检测未完成；按 I 重新检测。' : '正在自动检测本机后端；检测完成后可直接选择。'] : []),
    ...(effective?.hardwareDisabled || document?.capabilities?.hardwareDisabled ? [`硬件执行已禁用：${document?.capabilities?.disabledReason || '请用新版 start.cmd 重开并检查运行配置'}`] : []),
    ...(state.settings.backendId === 'generate-only' ? ['仅生成不需要本地 Python，也不运行正确性或性能测试。'] : []),
    ...(inspection ? [`已检查 Python ${inspection.pythonVersion || '未知'} · ${inspection.pythonExecutable}`,
      inspection.torch?.installed ? inspection.torch.cudaBuild === true ? `PyTorch ${inspection.torch.version} · CUDA ${inspection.torch.cudaVersion || 'build'}` : `CPU-only PyTorch ${inspection.torch.version || ''}：不能执行本机 GPU 迭代` : '未安装 PyTorch：不能执行本机 GPU 迭代',
      inspection.triton?.installed ? `Triton ${inspection.triton.version || ''}` : '缺少 Triton；仍可使用符合环境要求的 PyTorch 语言',
      inspection.compiler?.available ? `编译器 ${inspection.compiler.path}` : '缺少主机编译器；Triton/CUDA C++ 尚不可用',
      '这是软件元数据检查；尚未完成 GPU 实测准入。'] : ['尚未检查所选 Python；元数据通过后仍需设备准入。']),
    ...(document?.capabilities?.implementedLanguages?.length ? [`已实现语言：${document.capabilities.implementedLanguages.join('、')}`] : []),
    ...(document?.capabilities?.qualificationLanguages?.length ? [`需单独设备准入：${document.capabilities.qualificationLanguages.join('、')}`] : []),
  ];
  const tiny = height < 10;
  const visibleRows = tiny ? rows.filter((_, index) => index === state.fieldIndex) : rows;
  const minimumChrome = tiny ? 4 : 5, available = Math.max(0, height - minimumChrome - visibleRows.length);
  const start = Math.min(state.noteOffset || 0, Math.max(0, notes.length - available));
  return React.createElement(Box, { flexDirection: 'column', paddingX: 1, height, overflow: 'hidden' },
    React.createElement(Brand, { suffix: '执行环境 / 本地后端' }),
    line(effective ? `当前：${backendName(effective.backendId)} · ${effective.pythonExecutable || (effective.backendId === 'local-shared-gpu' ? '自动解析（检查查看实际路径）' : '无需 Python')}` : '正在读取执行配置…', { color: theme.muted }),
    ...visibleRows.map(([key, text]) => line(`${rows[state.fieldIndex]?.[0] === key ? '›' : ' '} ${text}`, { key, color: rows[state.fieldIndex]?.[0] === key ? theme.accent : undefined })),
    ...notes.slice(start, start + available).map((note, index) => line(note, { key: `note-${index}`, color: /禁用|CPU-only|缺少|未安装/u.test(note) ? theme.warn : theme.muted })),
    React.createElement(Box, { flexGrow: 1 }),
    line(busy ? '正在处理，请稍候…' : document?.editable === false ? `只读：${document.disabledReason || '当前运行实例已固定'}` : state.message || (document?.hotApplySupported
      ? document.application?.status === 'pending' ? `已保存，目标后端占用：${document.application.reason}；空闲后再次保存即可应用。` : ' '
      : document?.restartRequired ? '已保存的配置待重开生效；当前任务保持原模式。' : ' '), { color: state.error ? theme.error : theme.warn }),
    React.createElement(KeyBar, { width, items: [{ key: 'Enter', label: '保存/检查' }, { key: 'Ctrl+S', label: '保存' }, { key: 'Esc', label: '返回' }, { key: '↑↓/Tab', label: '选项' }] }),
    tiny ? null : React.createElement(KeyBar, { width, items: [{ key: 'PgUp/Dn', label: '详情' }, { key: '←→', label: '后端/Python' }, { key: 'I', label: '检查' }, { key: 'Ctrl+U', label: '清空' }] }));
};
