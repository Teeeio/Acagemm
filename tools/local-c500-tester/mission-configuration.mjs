import {
  copyMissionFormItem, deriveMissionForm, editMissionForm, missionDraftIssue, missionDimensionNote,
  missionFieldRow, missionFormFields, missionFormHint, missionSubmitLabel, applyMissionTestRecommendations,
} from './mission-form.mjs';
import { declaredOutputDtypes, missionReferenceMode } from './mission-spec.mjs';

// Presentation navigation only. Editor identity is transient React state; the
// form DTO and its validation/serialization remain owned by mission-form/spec.
const compact = (draft) => draft.mode === 'generic';
const structured = (draft) => (draft.inputMode || 'form') === 'form';
const pending = (row) => ['empty', 'error'].includes(row.state);
const tensorEditor = (field) => /^(tensor:(?:inputs|outputs):\d+):/u.exec(field)?.[1];
const shapeEditor = (field) => /^(shape:\d+):/u.exec(field)?.[1];
const itemField = (editor) => editor.replace(/^tensor:/u, 'tensorItem:').replace(/^shape:/u, 'shapeItem:');
const editorOf = (field) => field.replace(/^tensorItem:/u, 'tensor:').replace(/^shapeItem:/u, 'shape:');
const itemFields = (draft, editor) => missionFormFields(draft).filter((field) => field.startsWith(`${editor}:`) && !field.endsWith(':delete'));
const action = (field, label, value, note) => ({ field, label, shortLabel: label, value, text: value, kind: 'action', state: 'optional', required: false, recommended: false, ...(note ? { note: { tone: 'muted', text: note } } : {}) });

const formGroups = (draft) => {
  const fields = missionFormFields(draft);
  const semanticStart = fields.findIndex((field) => field.startsWith('tensor'));
  const testStart = fields.indexOf('seed'), submitStart = fields.indexOf('execution');
  const semantic = [...new Set(fields.slice(semanticStart, testStart).filter((field) => !field.startsWith('shape')).map((field) => {
    const editor = tensorEditor(field);
    return editor ? itemField(editor) : field;
  }))];
  const shapes = [...new Set(fields.filter((field) => field.startsWith('shape')).map((field) => {
    const editor = shapeEditor(field);
    return editor ? itemField(editor) : field;
  }))];
  return [
    { title: '任务与素材', fields: fields.slice(0, semanticStart) },
    { title: '张量与语义', fields: semantic },
    { title: '测试与性能', fields: ['testRecommendationSummary', 'testRecommendations', ...shapes, ...fields.slice(testStart, submitStart)] },
    { title: '确认提交', fields: [...fields.slice(submitStart), 'configurationReview'] },
  ];
};

const semanticFields = draft => structured(draft) ? formGroups(draft)[1].fields : [];
const shapeFields = draft => structured(draft) ? [
  ...formGroups(draft)[2].fields.filter(field => /^(shapeItem:|shapeAdd$)/u.test(field)),
  ...missionFormFields(draft).filter(field => ['requiredProfiles', 'primaryProfile'].includes(field)),
] : [];
const testFields = draft => structured(draft) ? formGroups(draft)[2].fields.filter(field => !/^(shapeItem:|shapeAdd$)/u.test(field)
  && !['requiredProfiles', 'primaryProfile'].includes(field)) : [];
const configurationGroups = (draft, presentation = {}) => {
  const fields = missionFormFields(draft), advanced = presentation.advancedGroups || [];
  const materialDetails = structured(draft)
    ? ['inputMode', ...fields.filter(field => ['sourceFiles', 'repository', 'dependencyFiles', 'targetArchitecture'].includes(field))]
    : fields.filter(field => !['mode', 'specPath', 'execution', 'timeBudget'].includes(field));
  return [
    { id: 'materials', title: '任务与素材', fields: ['configurationBackend', 'configurationAgent', ...(structured(draft)
      ? ['operator', 'goal', 'target', 'language', ...(draft.sourceMode === 'managed' ? ['baselineMode'] : []),
        ...(missionReferenceMode(draft) === 'file' ? ['baselineFile'] : [])] : ['specPath']),
      'configurationAdvanced:materials', ...(advanced.includes('materials') ? materialDetails : [])] },
    { id: 'semantics', title: '张量与语义', fields: [structured(draft) ? 'configurationSemantics' : 'configurationImportedSemantics'] },
    { id: 'tests', title: '测试与性能', fields: structured(draft)
      ? ['testRecommendationSummary', 'configurationShapes', 'funnelEnabled', 'configurationAdvanced:tests',
        ...(advanced.includes('tests') ? testFields(draft).filter(field => !['testRecommendationSummary', 'funnelEnabled'].includes(field)) : [])]
      : ['configurationImportedTests'] },
    { id: 'submit', title: '确认提交', fields: ['execution', ...(structured(draft) ? ['iterationMode'] : []), 'configurationReview', 'configurationAdvanced:submit',
      ...(advanced.includes('submit') ? fields.filter(field => ['timeBudget', 'fixedRounds', 'maxInFlight'].includes(field)) : [])] },
  ];
};
const overviewFields = (draft, presentation = {}) => configurationGroups(draft, presentation).flatMap(group => group.fields);
const compactCapacity = viewport => Math.max(1, (viewport.rows || 30) - 9);
const runtimeSummary = (presentation, kind) => {
  const document = presentation[kind === 'backend' ? 'executionSettings' : 'agentSettings'];
  if (!document?.effective) return '沿用运行配置，Enter 查看';
  const effective = document.effective;
  const value = kind === 'backend' ? effective.backendId === 'local-shared-gpu' ? '本机 NVIDIA GPU' : '仅生成候选'
    : `${effective.mode === 'codex-cli' ? 'Codex CLI' : effective.mode === 'claude-code' ? 'Claude Code' : effective.mode || 'Agent 默认'} · ${effective.mode === 'codex-cli' ? effective.codexModel || '默认模型' : effective.claudeModel || '默认模型'}`;
  return `${value}${kind === 'backend' && effective.hardwareDisabled ? ' · 硬件禁用' : ''}${document.restartRequired ? ' · 待重开生效' : ''}`;
};
const summaryStatus = (draft, fields) => {
  const problem = fields.map(field => /^(tensorItem|shapeItem):/u.test(field) ? itemRow(draft, field) : missionFieldRow(draft, field)).find(pending);
  return problem ? { state: problem.state, problem: problem.problem, note: { tone: 'warn', text: `待完善：${problem.shortLabel} · ${problem.problem || '请填写'}` } } : { state: 'ok' };
};

const itemRow = (draft, field) => {
  const editor = editorOf(field);
  const parts = itemFields(draft, editor).map((name) => missionFieldRow(draft, name));
  const problem = parts.find(pending);
  const dimensionNote = editor.startsWith('tensor:') ? missionDimensionNote(draft, `${editor}:shape`) : null;
  const get = (part) => parts.find((row) => row.field === `${editor}:${part}`)?.text || '';
  let label, value;
  if (editor.startsWith('tensor:')) {
    const [, side, index] = editor.split(':');
    label = `${side === 'inputs' ? '输入' : '输出'} ${Number(index) + 1}`;
    const dims = parts.filter((row) => /:dim:/u.test(row.field)).map((row) => row.text || '?');
    const layout = parts.find((row) => row.field === `${editor}:layout`)?.options?.find((option) => option.selected)?.label || '布局待选';
    value = `${get('name') || '未命名'}  ${get('dtype') || '类型待选'}  [${dims.join(' × ')}]  ${layout}`;
  } else {
    const index = Number(editor.split(':')[1]);
    const name = get('name');
    label = `shape ${index + 1}${name && name.trim() === draft.primaryProfile?.trim() ? ' ★' : ''}`;
    const dims = parts.filter((row) => /:dim:/u.test(row.field)).map((row) => `${row.field.split(':').at(-1)}=${row.text || '?'}`);
    value = `${name || '未命名'}  ${dims.join(' · ')}`;
  }
  return { ...action(field, label, value), required: true, state: problem?.state || 'ok', problem: problem?.problem,
    note: problem ? { tone: 'warn', text: `待完善：${problem.shortLabel} · ${problem.problem || '请填写'}` }
      : dimensionNote || { tone: 'muted', text: 'Enter 编辑 · 单项页面中可复制、删除' } };
};

const reviewRows = (draft) => {
  const value = (field) => missionFieldRow(draft, field).value;
  if (!structured(draft)) return [
    ...['specPath', 'operator', 'goal', 'target', 'language', 'execution', 'timeBudget'].map((field, index) => ({
      ...action(`review:${index}`, missionFieldRow(draft, field).shortLabel, value(field)), kind: 'summary',
    })), action('reviewSubmit', '确认提交', missionSubmitLabel(draft)), action('item:done', '返回修改', '返回配置总览'),
  ];
  const tensors = ['inputs', 'outputs'].map((side) => semanticFields(draft).filter((field) => field.startsWith(`tensorItem:${side}:`)).map((field) => itemRow(draft, field)));
  const shapes = draft.benchmarkShapes || [];
  const data = [
    ['任务', `${draft.operator || '未命名'} · ${value('language')} · ${value('target')}`],
    ['目标架构', draft.targetArchitecture ? `${draft.targetArchitecture} · 用户声明，首轮可检索；未经实测确认` : '未指定 · 架构专属经验暂不匹配，仍可开发'],
    ['优化目标', draft.goal || '待填写'],
    ['计算语义', draft.semanticMath || '待填写'],
    ['不变约束', draft.semanticConstraints || '待填写'],
    ['边界行为', draft.semanticBoundaries || '待填写'],
    ...tensors.flatMap((items, side) => items.length ? items.map((row) => [row.label, row.value]) : [[side ? '输出张量' : '输入张量', '尚未添加']]),
    ['正确性', `${draft.requestedCases || '?'} 例 · ${draft.requiredCategories || '类别待选'} · 种子 ${draft.seed || '?'}`],
    ['通用容差', `atol ${draft.atol || '?'} · rtol ${draft.rtol || '?'} · 余弦 < ${draft.cosineTolerance || '?'}`],
    ...Object.entries(draft.dtypeTolerance || {}).filter(([dtype, v]) => declaredOutputDtypes(draft).includes(dtype) && String(v).trim()).map(([dtype, v]) => [`${dtype} 容差`, String(v)]),
    ['性能场景', shapes.length ? shapes.map((item) => item.name || '未命名').join('、') : draft.requiredProfiles || '待填写'],
    ...shapes.map((item, index) => [item.name || `shape ${index + 1}`, Object.entries(item.dims || {}).map(([dim, size]) => `${dim}=${size || '?'}`).join(' · ')]),
    ['性能判定', draft.acceptancePolicyMode === 'protected' ? `保护 ${draft.protectedProfiles === 'all' ? '全部已声明场景' : draft.protectedProfiles || '待选'}；延迟退化 ≤ ${draft.maxRegressionPercent || '0'}%；主场景 ${draft.primaryProfile || '待选'} 判断目标` : `primary-only · 主场景 ${draft.primaryProfile || '待选'}`],
    ['采用与达标', draft.acceptancePolicyMode === 'protected' ? '全矩阵正确可用、保护场景通过且严格优于已有最佳才可保留；达到冻结目标另行标记，持平不算优化' : '未启用回退保护；必测场景不是保护场景'],
    ['测量参数', `预热 ${draft.warmup || '?'} · 测量 ${draft.repeats || '?'} · 收敛 ${draft.settleTolerance || '?'} / ${draft.maxSettlements || '?'}`],
    ['测试漏斗', draft.funnelEnabled === true ? `前置 ${draft.funnelPrefix || '待填'}；轻量场景 ${draft.funnelProfiles || '待填'}；预热 ${draft.funnelWarmup || '?'} / 测量 ${draft.funnelRepeats || '?'}；延迟比上限 ${draft.funnelMaxRatio || '?'}；筛选不计正式成绩` : '关闭 · 直接使用原正式测试'],
    ['参考实现', missionReferenceMode(draft) === 'agent' ? '按算子语义、后端和可用依赖匹配开源实现；无匹配时注明朴素参考' : draft.baselineFile || '未配置 · 可保存，启动前需补齐'],
    ['执行方式', missionSubmitLabel(draft)],
    ['迭代方式', value('iterationMode')],
    ...(draft.iterationMode && draft.iterationMode !== 'legacy' ? [['生成上限与在途窗口', `${draft.fixedRounds || '待填'} 次实际生成；在途 ${draft.iterationMode === 'lean-sync' ? '1（同步固定）' : draft.maxInFlight || '待填'}`]] : []),
    ['预算', draft.timeBudget ? `${Number(draft.timeBudget) / 60000} 分钟（${draft.timeBudget} ms）` : '未设置总预算'],
  ];
  return [...data.map(([label, value], index) => ({ ...action(`review:${index}`, label, value), kind: 'summary' })),
    action('reviewSubmit', '确认提交', missionSubmitLabel(draft)), action('item:done', '返回修改', '返回配置总览')];
};

export const missionConfigurationFields = (draft, editor = null, presentation = {}) => {
  if (!compact(draft)) return missionFormFields(draft);
  if (editor === 'review') return reviewRows(draft).map((row) => row.field);
  if (editor === 'semantics') return [...semanticFields(draft), 'item:done'];
  if (editor === 'shapes') return [...shapeFields(draft), 'item:done'];
  if (editor) return [...itemFields(draft, editor), ...(editor.startsWith('shape:') ? ['item:primary'] : []), 'item:done', 'item:copy', 'item:delete'];
  return overviewFields(draft, presentation);
};

const currentRow = (draft, field, editor, presentation = {}) => {
  if (field === 'configurationBackend') return action(field, '执行后端', runtimeSummary(presentation, 'backend'), '沿用当前软件配置；Enter 查看或修改，保存后按设置页提示应用。');
  if (field === 'configurationAgent') return action(field, '模型与 Agent', runtimeSummary(presentation, 'agent'), '沿用当前模型配置；Enter 查看或修改，不写入任务规格。');
  if (field.startsWith('configurationAdvanced:')) return action(field, '本类高级参数', (presentation.advancedGroups || []).includes(field.split(':')[1]) ? '收起 ↑' : '展开 ↓', '只展开本类参数；折叠不会改变已填值。');
  if (field === 'configurationImportedSemantics') return action(field, '张量与语义', '沿用规格文件 · 提交时完整校验');
  if (field === 'configurationImportedTests') return action(field, '测试与性能', '沿用规格文件 · 提交时完整校验');
  if (field === 'configurationSemantics') return { ...action(field, '输入输出与语义',
    `输入 ${String(draft.semanticInputs || '').split(';').filter(value => value.trim()).length} · 输出 ${String(draft.semanticOutputs || '').split(';').filter(value => value.trim()).length} · ${draft.semanticMath ? '计算已填写' : '待填写计算'}`),
    required: true, ...summaryStatus(draft, semanticFields(draft)) };
  if (field === 'configurationShapes') return { ...action(field, '性能场景', (draft.benchmarkShapes || []).length
    ? `${draft.benchmarkShapes.length} 个 · 主场景 ${draft.primaryProfile || '待选'}` : draft.requiredProfiles ? `${draft.requiredProfiles} · 主场景 ${draft.primaryProfile || '待选'}` : '尚未配置 · Enter 添加'),
    required: true, ...summaryStatus(draft, shapeFields(draft)) };
  if (/^(tensorItem|shapeItem):/u.test(field)) return itemRow(draft, field);
  if (field === 'testRecommendationSummary') return { ...action(field, '当前测试与测量',
    `${draft.requestedCases || '?'} 例 · 预热 ${draft.warmup || '?'} · 测量 ${draft.repeats || '?'} · p50`,
    'Enter 展开高级测试参数；提交使用当前实际值。'), required: true,
    ...summaryStatus(draft, testFields(draft).filter(name => !['testRecommendationSummary', 'testRecommendations',
      'acceptancePolicyMode', 'protectedProfiles', 'maxRegressionPercent'].includes(name))) };
  if (field === 'testRecommendations') return action(field, '补齐推荐配置', 'Enter 补齐空值 · 保留已填写参数',
    '仅补齐测试与测量空值；不改变已填写值、张量、计算语义或性能 shape。');
  if (field === 'configurationReview') return action(field, '检查并提交', '查看完整配置摘要 →');
  if (field === 'item:done') return action(field, '完成编辑', '返回总览 · 修改保留在草稿中');
  if (field === 'item:copy') return action(field, '复制一份', '保留参数，使用新名称');
  if (field === 'item:delete') return action(field, '删除此项', editor?.startsWith('shape:') ? '删除此 shape' : '删除此张量');
  if (field === 'item:primary') {
    const name = draft.benchmarkShapes?.[Number(editor.split(':')[1])]?.name;
    return action(field, '设为主场景', name && name === draft.primaryProfile ? '★ 当前主场景' : draft.acceptancePolicyMode === 'protected'
      ? '以此 shape 判断成功目标（保护规则仍适用其他场景）' : 'primary-only：其他场景未启用回退保护');
  }
  return missionFieldRow(draft, field);
};

const fieldHint = (draft, field, editor) => {
  if (field === 'configurationBackend' || field === 'configurationAgent') return 'Enter 打开软件配置；当前任务沿用生效配置。';
  if (field.startsWith('configurationAdvanced:')) return 'Enter 展开或收起本类高级参数；已填值保留。';
  if (field === 'configurationImportedSemantics' || field === 'configurationImportedTests') return '规格文件提供本类内容；PgUp/PgDn 切换分类。';
  if (field === 'configurationSemantics') return 'Enter 配置张量、计算、不变约束和边界行为。';
  if (field === 'configurationShapes') return 'Enter 配置性能场景和主场景。';
  if (field === 'testRecommendationSummary') return 'Enter 展开高级测试；推荐值可编辑，p50 不代表已有实测结果。';
  if (field === 'testRecommendations') return 'Enter 补齐尚未填写的测试与测量参数；已有值和无效输入保留，需单独修正。';
  if (editor === 'review') return '检查本次配置；仅在“确认提交”执行创建。Esc 返回修改，Ctrl+S 可保存草稿。';
  if (editor) {
    if (field === 'item:primary') return draft.acceptancePolicyMode === 'protected'
      ? '主场景判断成功目标；其他 shape 仍完整测试，并按已声明保护规则限制退化。'
      : '主场景决定性能采用；其他 shape 仍完整测试，但未启用回退保护。';
    if (field.startsWith('item:')) return '修改实时保留在当前草稿中；Esc 返回总览，Ctrl+S 保存草稿。';
    return missionFormHint(draft, field).replace(/Ctrl\+D 删除这个 shape。/gu, 'Esc 返回总览。');
  }
  if (/^(tensorItem|shapeItem):/u.test(field)) return 'Enter 打开单项编辑 · PgUp/PgDn 切换分组 · Ctrl+S 保存草稿';
  if (field === 'configurationReview') return '先查看任务、张量、测试和执行方式，再确认提交。';
  return missionFormHint(draft, field);
};

export const deriveMissionConfiguration = (draft, fieldIndex = 0, viewport = {}, editor = null, presentation = {}) => {
  if (!compact(draft)) return deriveMissionForm(draft, fieldIndex, viewport);
  const fields = missionConfigurationFields(draft, editor, presentation);
  const index = Math.max(0, Math.min(fields.length - 1, fieldIndex));
  const capacity = compactCapacity(viewport);
  const summaryRows = editor === 'review' ? reviewRows(draft) : null;
  const allRows = fields.map((field) => summaryRows?.find((row) => row.field === field) || currentRow(draft, field, editor, presentation));
  const groups = editor ? [{ title: editor === 'review' ? '提交预览' : editor === 'semantics' ? '输入输出与语义' : editor === 'shapes' ? '性能场景' : editor.startsWith('shape:') ? '编辑性能场景' : '编辑张量', fields }] : configurationGroups(draft, presentation);
  const groupIndex = groups.findIndex((group) => group.fields.includes(fields[index]));
  const group = groups[groupIndex];
  const within = group.fields.indexOf(fields[index]);
  const start = Math.floor(within / capacity) * capacity;
  const before = groups.slice(0, groupIndex).reduce((sum, item) => sum + Math.ceil(item.fields.length / capacity), 0);
  const total = groups.reduce((sum, item) => sum + Math.ceil(item.fields.length / capacity), 0);
  const issue = missionDraftIssue(draft);
  return {
    height: Math.max(1, (viewport.rows || 30) - 2), compact: true, simple: true, editor, advancedGroups: presentation.advancedGroups || [],
    title: !editor ? null : ['review', 'semantics', 'shapes'].includes(editor) ? group.title : `${group.title} · ${currentRow(draft, itemField(editor), editor, presentation).value}`,
    group: group.title,
    groups: groups.map((item, at) => ({ title: item.title, total: item.fields.length, done: item.fields.filter((field) => !pending(allRows.find((row) => row.field === field))).length, active: at === groupIndex })),
    rows: group.fields.slice(start, start + capacity).map((field) => ({ ...allRows.find((row) => row.field === field), selected: field === fields[index] })),
    page: `${before + Math.floor(within / capacity) + 1}/${total}`, pageCount: total,
    hint: fieldHint(draft, fields[index], editor), submitLabel: missionSubmitLabel(draft),
    ready: !issue, blocking: missionFormFields(draft).filter((field) => pending(missionFieldRow(draft, field))).length,
  };
};

export const missionConfigurationIssue = (draft, presentation = {}) => {
  const issue = missionDraftIssue(draft);
  if (!issue || !compact(draft)) return issue;
  const field = missionFormFields(draft)[issue.fieldIndex];
  const editor = tensorEditor(field || '') || shapeEditor(field || '')
    || (semanticFields(draft).includes(field) ? 'semantics' : shapeFields(draft).includes(field) ? 'shapes' : null);
  let advancedGroups = presentation.advancedGroups || [];
  if (!editor && !overviewFields(draft, presentation).includes(field)) {
    const group = configurationGroups(draft, { advancedGroups: ['materials', 'tests', 'submit'] }).find(group => group.fields.includes(field));
    if (group && !advancedGroups.includes(group.id)) advancedGroups = [...advancedGroups, group.id];
  }
  return { ...issue, editor, advancedGroups, fieldIndex: Math.max(0, missionConfigurationFields(draft, editor, { ...presentation, advancedGroups }).indexOf(field)) };
};

export const editMissionConfiguration = ({ draft, fieldIndex = 0, editor = null, input = '', key = {}, viewport = {}, presentation = {} }) => {
  if (!compact(draft)) return { ...editMissionForm({ draft, fieldIndex, input, key }), editor: null };
  const fields = missionConfigurationFields(draft, editor, presentation);
  const index = Math.max(0, Math.min(fields.length - 1, fieldIndex));
  const field = fields[index];
  const result = { draft, fieldIndex: index, editor, submit: false, advancedGroups: presentation.advancedGroups || [] };
  const close = (nextDraft = draft) => {
    const overview = missionConfigurationFields(nextDraft, null, presentation);
    const wanted = editor === 'review' ? 'configurationReview' : editor === 'shapes' || editor?.startsWith('shape:') ? 'configurationShapes' : 'configurationSemantics';
    return { ...result, draft: nextDraft, editor: null, fieldIndex: Math.max(0, overview.indexOf(wanted)) };
  };
  const open = (nextDraft, nextEditor, firstField) => ({ ...result, draft: nextDraft, editor: nextEditor, fieldIndex: Math.max(0, missionConfigurationFields(nextDraft, nextEditor, presentation).indexOf(firstField)) });
  if (editor && (key.escape || key.return && field === 'item:done')) return close();
  const direction = key.upArrow || key.tab && key.shift ? -1 : key.downArrow || key.tab ? 1 : 0;
  if (direction) return { ...result, fieldIndex: (index + direction + fields.length) % fields.length };
  if (key.pageUp || key.pageDown) {
    if (!editor) {
      const groups = configurationGroups(draft, presentation), at = groups.findIndex(group => group.fields.includes(field));
      const next = groups[(at + (key.pageDown ? 1 : -1) + groups.length) % groups.length];
      return { ...result, fieldIndex: fields.indexOf(next.fields[0]) };
    }
    return { ...result, fieldIndex: Math.max(0, Math.min(fields.length - 1, index + (key.pageDown ? 1 : -1) * compactCapacity(viewport))) };
  }
  if (editor === 'review') return key.return && field === 'reviewSubmit' ? { ...result, submit: true }
    : key.return ? { ...result, fieldIndex: (index + 1) % fields.length } : result;
  if (field === 'configurationBackend') return key.return ? { ...result, openExecutionSettings: true } : result;
  if (field === 'configurationAgent') return key.return ? { ...result, openAgentSettings: true } : result;
  if (field.startsWith('configurationAdvanced:')) {
    const group = field.split(':')[1];
    return key.return ? { ...result, advancedGroups: result.advancedGroups.includes(group)
      ? result.advancedGroups.filter(value => value !== group) : [...result.advancedGroups, group] } : result;
  }
  if (field === 'configurationImportedSemantics' || field === 'configurationImportedTests') return result;
  if (field === 'configurationSemantics') return key.return ? open(draft, 'semantics') : result;
  if (field === 'configurationShapes') return key.return ? open(draft, 'shapes') : result;
  if (field === 'testRecommendations') return key.return ? { ...result, draft: applyMissionTestRecommendations(draft) } : result;
  if (field === 'testRecommendationSummary') {
    const advancedGroups = result.advancedGroups.includes('tests') ? result.advancedGroups : [...result.advancedGroups, 'tests'];
    return key.return ? { ...result, advancedGroups,
      fieldIndex: Math.max(0, missionConfigurationFields(draft, null, { ...presentation, advancedGroups }).indexOf('seed')) } : result;
  }
  const itemEditor = editor && !['semantics', 'shapes'].includes(editor);
  if (itemEditor && (key.return && field === 'item:delete' || key.ctrl && input === 'd')) {
    const target = `${editor}:name`;
    const removed = editMissionForm({ draft, fieldIndex: missionFormFields(draft).indexOf(target), key: { ctrl: true }, input: 'd' });
    return close(removed.draft);
  }
  if (itemEditor && key.return && field === 'item:copy') {
    const copied = copyMissionFormItem(draft, editor);
    return copied.issue ? { ...result, issue: copied.issue } : open(copied.draft, copied.editor, `${copied.editor}:name`);
  }
  if (itemEditor && key.return && field === 'item:primary') {
    const name = draft.benchmarkShapes?.[Number(editor.split(':')[1])]?.name?.trim();
    if (!name) return { ...result, issue: '请先填写 shape 名称。' };
    const changed = editMissionForm({ draft, fieldIndex: missionFormFields(draft).indexOf(`${editor}:name`), input: '*' });
    return { ...result, draft: changed.draft };
  }
  if (key.return && /^(tensorItem|shapeItem):/u.test(field)) return open(draft, editorOf(field), `${editorOf(field)}:name`);
  if (key.return && field === 'configurationReview') return open(draft, 'review', 'review:0');
  if (field.startsWith('item:') || /^(tensorItem|shapeItem):/u.test(field) || field === 'configurationReview') return result;
  const baseIndex = missionFormFields(draft).indexOf(field);
  if (key.return && (field.startsWith('tensorAdd:') || field.startsWith('tensorTemplate:') || field === 'shapeAdd')) {
    if (field === 'shapeAdd' && (draft.benchmarkShapes || []).length >= 16) return { ...result, issue: '最多配置 16 个性能 shape。' };
    const added = editMissionForm({ draft, fieldIndex: baseIndex, key });
    const landing = missionFormFields(added.draft)[added.fieldIndex];
    return open(added.draft, tensorEditor(landing) || shapeEditor(landing), landing);
  }
  if (key.return && field === 'baselineFile' && draft.sourceMode === 'managed') return { ...result, browseSources: true, browseBaseline: true };
  if (key.return && field !== 'sourceFiles') return { ...result, fieldIndex: (index + 1) % fields.length };
  const edited = editMissionForm({ draft, fieldIndex: baseIndex, input, key });
  const nextFields = missionConfigurationFields(edited.draft, editor, presentation);
  return { ...result, ...edited, editor: compact(edited.draft) ? editor : null, fieldIndex: Math.max(0, nextFields.indexOf(field)) };
};
