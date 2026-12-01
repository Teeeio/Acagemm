import React from 'react';
import { Box, Text } from 'ink';
import { Brand, clipDisplay, clipDisplayStart, KeyBar, theme } from './chrome.mjs';

export const ContinueMissionForm = ({ context, message = '', busy = false, viewport = {} }) => {
  const height = Math.max(1, (viewport.rows || 30) - 2), framed = height >= 8;
  const width = Math.max(1, (viewport.columns || 80) - (framed ? 4 : 2));
  const line = (value, props = {}) => React.createElement(Text, { wrap: 'truncate-end', ...props }, clipDisplay(value, width));
  const budget = context.missionBudgetMs ? `${Math.round(context.missionBudgetMs / 60000)} 分钟` : '不限制总时长';
  return React.createElement(Box, { flexDirection: 'column', height, overflow: 'hidden', paddingX: 1,
    borderStyle: framed ? 'round' : undefined },
  React.createElement(Brand, { suffix: '修改目标继续' }),
  framed ? line(`原任务 ${context.missionId} · 原目标：${context.oldGoal}`, { color: theme.muted }) : null,
  line('新目标（计算语义保持不变）：', { color: theme.accent }),
  React.createElement(Text, { wrap: 'truncate-end', color: theme.accent }, clipDisplayStart(context.goal, width) || '请输入新的优化目标'),
  line(`新任务预算：${budget} · 继承原源码和参考`, { color: theme.muted }),
  height >= 12 ? line('原任务、测试记录和已使用预算保留；新任务重新验证目标。', { color: theme.muted }) : null,
  React.createElement(Box, { flexGrow: 1 }),
  message ? line(message, { color: theme.warn }) : null,
  React.createElement(KeyBar, { width, items: busy ? [{ key: '等待', label: '正在提交' }]
    : [{ key: 'Enter', label: '保存并继续' }, { key: 'Ctrl+U', label: '清空' }, { key: 'Esc', label: '取消' }] }));
};
