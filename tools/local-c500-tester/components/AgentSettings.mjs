import React from 'react';
import { Box, Text } from 'ink';
import { Brand, clipDisplay, clipDisplayStart, KeyBar, theme } from './chrome.mjs';
import { agentBackendLabel, agentSettingsDirty, agentSettingsFields } from '../agent-settings-form.mjs';

// Renders only the API DTO and local edit state. Saving, refreshing and keyboard
// handling belong to App; this screen never touches files, HTTP or processes.
export const AgentSettings = ({ document = null, settings = {}, fieldIndex = 0, busy = false, message = '', error = false, viewport = {} }) => {
  const height = Math.max(1, (viewport.rows || 30) - 2), width = Math.max(1, (viewport.columns || 80) - 2);
  const fields = agentSettingsFields(settings, document), index = Math.min(fieldIndex, fields.length - 1);
  const compact = height < Math.max(17, 8 + (document?.backends?.length || 0) + fields.length * 2);
  const tiny = height < 10;
  const effective = document?.effective;
  const model = effective?.mode === 'codex-cli' ? effective.codexModel : effective?.claudeModel;
  const line = (value, props = {}) => React.createElement(Text, { wrap: 'truncate-end', ...props }, clipDisplay(value, width));
  const backends = document?.backends, unavailable = backends?.filter(item => !item.available) || [];
  const selectedBackend = backends?.find(item => item.id === settings.mode);
  const modeUnavailable = backends !== undefined && !selectedBackend?.available;
  const valueOf = field => field.key === 'mode' ? agentBackendLabel(settings.mode) + (modeUnavailable ? '（不可用）' : '')
    : field.type === 'action' ? 'Enter 保存 · 下次启动生效' : settings[field.key] || '（空：继承宿主/CLI 默认）';
  const current = effective ? `当前请求：${agentBackendLabel(effective.mode)} · ${model || '默认模型'}${effective.mode === 'codex-cli' ? ` · ${effective.codexReasoningEffort || '默认强度'}` : ''}` : '当前请求：正在读取…';
  const status = !document ? '正在读取 Agent 配置…' : !document.editable ? `只读：${document.disabledReason || '此运行时不允许修改设置'}`
    : agentSettingsDirty(settings, document) ? '有未保存修改 · 保存后下次启动生效'
      : document.restartRequired ? '已保存 · 待下次启动生效' : '已保存设置与当前请求一致';
  const modeHint = fields[index]?.key === 'mode' && backends !== undefined
    ? modeUnavailable ? selectedBackend?.reason || '未检测到可用 Agent 入口，请安装后 Ctrl+R 刷新'
      : unavailable.length ? unavailable[0].reason : '←/→ 切换检测到的入口；认证未验证' : null;
  return React.createElement(Box, { flexDirection: 'column', height, overflow: 'hidden', paddingX: 1 },
    React.createElement(Brand, { suffix: 'Agent 设置' }),
    height >= 8 ? line(current, { color: theme.muted }) : null,
    line(status, { color: document?.editable === false ? theme.warn : theme.accent }),
    ...(backends === undefined || tiny ? [] : compact
      ? [line('本机检测：' + (backends.map(item => item.label + (item.available ? ' ✓' : ' ✕')).join(' · ') || '无可用入口'), { color: theme.muted })]
      : backends.map(item => line(item.label + '：' + (item.available ? '入口可用 · 认证未验证' : item.reason || '未检测到可用入口'), { key: item.id, color: item.available ? theme.muted : theme.warn }))),
    ...fields.flatMap((field, position) => compact && position !== index ? [] : [
      line(`${position === index ? '›' : ' '} ${field.label}${compact ? `  ${position + 1}/${fields.length}` : ''}`, { key: `${field.key}-label`, color: position === index ? theme.accent : theme.muted, bold: position === index }),
      line(clipDisplayStart(valueOf(field), width), { key: `${field.key}-value` }),
    ]),
    tiny ? null : line(modeHint || (fields[index]?.type === 'choice' ? '←/→ 切换选项；空值使用默认配置' : fields[index]?.type === 'text' ? '直接输入模型 ID；Ctrl+U 清空' : '仅保存配置；不会停止或重启任务'), { color: theme.muted }),
    !compact ? line('此页不保存密钥；认证仍由本机 Agent 管理。', { color: theme.muted }) : null,
    React.createElement(Box, { flexGrow: 1 }),
    line(busy ? '正在处理，请稍候…' : message || ' ', { color: error ? theme.error : theme.warn }),
    React.createElement(KeyBar, { width, items: [{ key: 'Ctrl+S', label: '保存' }, { key: 'Esc', label: '返回' }, { key: 'Tab/↑↓', label: '选项' }] }),
    tiny ? null : line('[Ctrl+R] 刷新并保留修改 · 保存后 Q 退出重开', { color: theme.muted }),
  );
};
