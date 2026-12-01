import React from 'react';
import { Box, Text } from 'ink';
import { Brand, clipDisplay, KeyBar, theme } from './chrome.mjs';
import {
  agentConnectionCapacity, agentConnectionFields, agentConnectionMask, agentConnectionPage,
  agentConnectionProvider, agentConnectionRows, agentConnectionText,
} from '../agent-connections-form.mjs';

// Presentation only. App owns service calls and all transient secret input.
export const AgentConnections = ({ state, busy = false, viewport = {} }) => {
  const height = Math.max(1, (viewport.rows || 30) - 2), width = Math.max(1, (viewport.columns || 80) - 2);
  const tiny = height < 9;
  const line = (value, props = {}) => React.createElement(Text, { wrap: 'truncate-end', ...props }, clipDisplay(agentConnectionText(value), width));
  const provider = agentConnectionProvider(state), rows = agentConnectionRows(state);
  const index = Math.min(state.index, Math.max(0, rows.length - 1));
  const readOnly = state.document?.editable === false;
  let content, firstHint = '', secondHint = '[Esc] 返回';
  if (state.step === 'connect') {
    const fields = agentConnectionFields(provider);
    content = [
      line(`${provider?.name || '服务商'} · ${provider?.customBaseUrl ? '填写服务地址' : provider?.baseUrl || ''}`, { color: theme.muted }),
      ...fields.map((field, position) => line(`${position === state.fieldIndex ? '›' : ' '} ${field.label}${field.key === 'apiKey' ? `  ${agentConnectionMask(state.apiKey)}` : field.key === 'baseUrl' ? `  ${state.baseUrl || '输入完整 API 地址'}` : ''}`, { key: field.key, color: position === state.fieldIndex ? theme.accent : undefined })),
      line('密钥仅用于所选服务；读取目录不会生成算子。', { color: theme.muted }),
    ];
    firstHint = '[Enter] 下一步/连接 [↑↓] 选项';
    secondHint = '[Ctrl+U] 清空 [Esc] 服务商';
  } else if (state.step === 'result') {
    content = [
      line(state.result?.applied ? '✓ 已应用' : '✓ 已保存 · 重开后生效', { color: theme.ok, bold: true }),
      line(state.connection?.name || ''),
      line(state.result?.modelName || state.result?.modelId || ''),
      line(state.result?.applied ? '后续生成使用此模型。' : '已有任务或运行时约束；重开后应用。', { color: theme.muted }),
    ];
    firstHint = '[Enter] 返回服务商 [Esc] 模型列表';
    secondHint = '[Shift+E] 执行环境 [A] 高级 Agent 设置';
  } else {
    content = [
      line(`搜索：${state.query || (state.step === 'models' ? '输入模型名称' : '输入服务商名称')}`, { color: theme.accent }),
      ...agentConnectionPage(rows, index, agentConnectionCapacity(viewport)).map((row, position) => row.kind === 'heading'
        ? line(row.name, { key: `heading-${position}`, color: theme.muted })
        : line(`${row.index === index ? '›' : ' '} ${row.kind === 'connection' ? '✓ ' : ''}${row.name}${row.kind === 'model' && row.name !== row.id ? ` · ${row.id}` : ''}`, { key: `${row.kind}-${row.id}`, color: row.index === index ? theme.accent : undefined, bold: row.index === index })),
      !rows.length ? line(state.document ? state.step === 'models' ? '没有匹配模型；按 R 重新获取。' : '没有匹配服务商。' : '正在读取服务商…', { color: theme.muted }) : null,
    ];
    firstHint = '[↑↓/PgUp/Dn] 选择 [Enter] 确认';
    secondHint = state.step === 'models' ? '[R] 刷新模型 [Ctrl+U] 清空 [Esc] 返回' : '[Shift+E] 执行环境 [R] 刷新 [A] 高级 [Esc] 返回';
  }
  const context = state.step === 'models' ? `${state.connection?.name || ''} · 模型目录已读取 · ${rows.length ? `${index + 1}/${rows.length}` : '0 个模型'}` : '生成需要本机 Claude Code 执行引擎';
  const message = readOnly ? `只读：${state.document.disabledReason || '当前运行时不允许配置'}` : busy ? '正在处理，请稍候…' : state.message || ' ';
  return React.createElement(Box, { flexDirection: 'column', height, overflow: 'hidden', paddingX: 1 },
    React.createElement(Brand, { suffix: '模型与服务' }),
    tiny ? null : line(context, { color: theme.muted }),
    React.createElement(Box, { flexDirection: 'column', minHeight: 0, flexGrow: 1, overflow: 'hidden' }, ...content),
    line(message, { color: readOnly ? theme.warn : state.error ? theme.error : theme.ok }),
    width < 60 ? React.createElement(KeyBar, { width, items: [{ key: 'Enter', label: '确认' }, { key: 'Esc', label: '返回' }, { key: '↑↓', label: '选择' }, { key: 'Shift+E', label: '环境' }, { key: 'A', label: '高级' }] }) : line(firstHint, { color: theme.accent }),
    tiny ? null : width < 60 ? line('PgUp/Dn 翻页 · R 刷新', { color: theme.muted }) : line(secondHint, { color: theme.muted }),
  );
};
