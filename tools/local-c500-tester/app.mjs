import React, { useEffect, useRef, useState } from 'react';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Box, render, Text, useApp, useInput, useStdout } from 'ink';
import { Dashboard } from './components/Dashboard.mjs';
import { clipDisplayStart, KeyBar } from './components/chrome.mjs';
import { OperationDetails, detailCapacity, physicalDetailLines } from './components/OperationDetails.mjs';
import { feedbackText, operationErrorMessage, operationErrorLines, doctorFeedbackLines, operationExportLines } from './operation-feedback.mjs';
import { MissionHistory } from './components/MissionHistory.mjs';
import { assertMissionHistory, historyCapacity, historySections, missionHistoryLines } from './mission-history.mjs';
import { CreateMissionForm } from './components/CreateMissionForm.mjs';
import { MissionSourcePicker, sourcePickerRows, sourcePickerActions, sourcePickerCapacity, inheritedSourceSelection } from './components/MissionSourcePicker.mjs';
import { MissionEntry, focusedMission, missionEntryRows } from './components/MissionEntry.mjs';
import { ContinueMissionForm } from './components/ContinueMissionForm.mjs';
import { AgentSettings } from './components/AgentSettings.mjs';
import { agentSettingsFields, agentSettingsValues, editAgentSettings, refreshAgentSettingsDraft } from './agent-settings-form.mjs';
import { AgentConnections } from './components/AgentConnections.mjs';
import { ExecutionSettings } from './components/ExecutionSettings.mjs';
import { createExecutionSettingsState, editExecutionSettings } from './execution-settings-form.mjs';
import { agentConnectionCapacity, agentConnectionError, agentConnectionFields, agentConnectionInput, agentConnectionMove, agentConnectionProvider, agentConnectionProviderRows, agentConnectionRows, createAgentConnectionsState } from './agent-connections-form.mjs';
import { deriveTuiViewModel, referencePreparationLines, operationalDetailLines, loadTuiState, projectExperienceLines, resolveDashboardCommand, roundExperienceLines, knowledgeDetailLines, knowledgeImportPreviewLines, knowledgeProbeLines, knowledgeEditorFields, editKnowledgeField } from './tui-state.mjs';
import { createTerminalScreenSession } from './terminal-screen.mjs';
import { createTerminalFrameOutput } from './terminal-frame-output.mjs';
import { createLatestRefreshGate, formatOperationResultMessage, reconcileOperationSnapshot, reconcileTuiSnapshot } from './tui-refresh.mjs';
import { createMissionDraft, missionFieldOptions, missionSubmitLabel } from './mission-form.mjs';
import { editMissionConfiguration, missionConfigurationFields, missionConfigurationIssue } from './mission-configuration.mjs';
import { displayStatus } from './ui-labels.mjs';
import { promptExistingRuntime } from './existing-runtime-prompt.mjs';
import * as productionApi from './production-api.mjs';

const initialSnapshot = { state: {}, mission: null, health: {}, tasks: [] };
const defaultServices = { ...productionApi, loadTuiState };
// Text truncation limits width, not embedded newlines. Page physical lines so
// learned multi-line observations cannot consume the fixed header/footer rows.
const experiencePanelLines = (result, knowledge = {}, viewport = {}) => {
  const lines = knowledge.editor ? [
    ...knowledgeEditorFields[knowledge.editor.kind].flatMap((field, index) => [
      `${index === knowledge.editor.index ? '› ' : '  '}${field.label} (${String(knowledge.editor.values[field.key] ?? '').length}/${field.max})`,
      index === knowledge.editor.index ? clipDisplayStart(String(knowledge.editor.values[field.key] ?? ''), Math.max(8, (viewport.columns || 80) - 4)) : '已保留输入',
    ]),
    '当前字段显示末尾；Ctrl+U 清空。Enter 下一字段，末字段提交；Tab 切换。',
    ...(knowledge.editor.kind === 'access' ? ['只填写其它现有项目；对方条目还须 shared。配置不授予私有材料访问权。',
      `现有项目：${(knowledge.catalog || []).map(project => project.id).join(', ')}`] : []),
  ] : knowledge.view === 'help' ? [
    '知识库操作 · 所有维护经过 Production API',
    ...knowledgeHints({ view: 'list' }), ...knowledgeHints({ view: 'detail' }), ...knowledgeHints({ view: 'import' }),
    '[Q] 查询文件  [M] 用当前 Mission 的后端条件只读试查',
    '[O] 本轮选择与使用审计  [C] 配置允许读取的共享 Project IDs',
    '[PgUp/PgDn] 翻页；历史版本只读；共享须后端独立审查。',
    '编辑：[Enter] 下一字段/提交，[Tab] 切换，[Ctrl+U] 清空，[Esc] 取消。',
    '失败保留输入；R 明确刷新或重新预览，不自动重试或应用。',
  ] : knowledge.view === 'detail' ? knowledgeDetailLines(knowledge.detail, knowledge.detailRecords || result?.experiences)
    : knowledge.view === 'import' ? knowledgeImportPreviewLines(knowledge.import)
      : knowledge.view === 'probe' ? knowledgeProbeLines(knowledge.probe)
        : knowledge.view === 'audit' ? result?.selectionLines || ['尚无本轮审计。']
          : [...(result?.selectionLines || []), '项目库存 · 召回和引用不等于有效采用。', `筛选 ${JSON.stringify(knowledge.filters || {})}`,
            ...projectExperienceLines(result, { selectedIndex: knowledge.index ?? 0 })];
  return lines.flatMap(line => String(line).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '').split(/\r\n|\r|\n/u));
};

const knowledgeHints = knowledge => knowledge.editor ? ['[Enter] 下一项/提交  [Tab] 切换  [Ctrl+U] 清空  [Esc] 取消']
  : knowledge.view === 'list' ? ['[↑↓] 选择  [Enter] 详情  [PgUp/Dn] 翻页  [?] 帮助', '[I] 导入  [F] 筛选  [R] 刷新  [Esc] 返回']
    : knowledge.view === 'detail' ? ['[ / ] 历史版本  [R] 最新  [E] 修订  [X] 停/启用', '[A] 人工注释  [S] 共享/收回  [↑↓] 滚动  [Esc] 列表']
      : knowledge.view === 'import' ? ['[A] 应用预览  [R] 重新预览  [I] 换包', '[↑↓] 滚动  [?] 帮助  [Esc] 列表']
        : ['[↑↓] 滚动  [R] 刷新  [Q] 查询文件', '[M] 当前任务试查  [?] 帮助  [Esc] 列表'];
const knowledgeFrame = (result, knowledge, viewport) => {
  const hints = physicalDetailLines((viewport.columns || 80) < 72
    ? [knowledge.editor ? '[Enter] 下一项/提交  [Esc] 取消' : '[?] 帮助  [Esc] 返回'] : knowledgeHints(knowledge), viewport);
  return { lines: physicalDetailLines(experiencePanelLines(result, knowledge, viewport), viewport), hints,
    capacity: Math.max(1, (viewport.rows || 30) - 7 - hints.length) };
};

export const App = ({ services = defaultServices } = {}) => {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [viewport, setViewport] = useState(() => ({ columns: stdout?.columns, rows: stdout?.rows }));
  const [mode, setMode] = useState('home');
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [loaded, setLoaded] = useState(false);
  const [entryChoice, setEntryChoice] = useState(0);
  const [selectedMissionId, setSelectedMissionId] = useState(null);
  const [openedMissionId, setOpenedMissionId] = useState(null);
  const [formReturnMode, setFormReturnMode] = useState('home');
  const [draft, setDraft] = useState(createMissionDraft);
  const [fieldIndex, setFieldIndex] = useState(0);
  const [formEditor, setFormEditor] = useState(null);
  const [advancedGroups, setAdvancedGroups] = useState([]);
  const [formExecutionDocument, setFormExecutionDocument] = useState(null);
  const [formAgentDocument, setFormAgentDocument] = useState(null);
  const [formIssue, setFormIssue] = useState('');
  const [sourceBrowser, setSourceBrowser] = useState({ directory: null, index: 0, selections: [], preview: {}, review: false, actionIndex: -1, recent: [] });
  const [message, setMessage] = useState('正在连接生产运行时 (Connecting to production runtime...)');
  const [referenceOperation, setReferenceOperation] = useState(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [doctorResult, setDoctorResult] = useState(null);
  const [operationError, setOperationError] = useState(null);
  const [exportReceipt, setExportReceipt] = useState(null);
  const [goalContinuation, setGoalContinuation] = useState(null);
  const [detailOffset, setDetailOffset] = useState(0);
  const [detailReturnMode, setDetailReturnMode] = useState('dashboard');
  const [experienceResult, setExperienceResult] = useState(null);
  const [experienceOffset, setExperienceOffset] = useState(0);
  const [knowledge, setKnowledge] = useState({ view: 'list', index: 0, filters: {}, editor: null });
  const [agentSettings, setAgentSettings] = useState({ document: null, settings: agentSettingsValues(), fieldIndex: 0, message: '', error: false, needsRefresh: false, saved: false });
  const [agentSettingsReturnMode, setAgentSettingsReturnMode] = useState('home');
  const [agentConnections, setAgentConnections] = useState(createAgentConnectionsState);
  const [agentConnectionsReturnMode, setAgentConnectionsReturnMode] = useState('home');
  const [executionSettings, setExecutionSettings] = useState(createExecutionSettingsState);
  const [executionSettingsReturnMode, setExecutionSettingsReturnMode] = useState('agent-connections');
  const [historyDocument, setHistoryDocument] = useState(null);
  const [historySection, setHistorySection] = useState(0);
  const [historyOffset, setHistoryOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const operationBusy = useRef(false);
  const refreshGate = useRef(createLatestRefreshGate());
  const snapshotRef = useRef(initialSnapshot);
  const mounted = useRef(true);
  const formPresentation = { advancedGroups,
    executionSettings: formExecutionDocument,
    agentSettings: formAgentDocument };

  const commitSnapshot = (next) => {
    if (!mounted.current) return snapshotRef.current;
    const current = snapshotRef.current;
    const accepted = reconcileTuiSnapshot(current, next);
    // React 18 retains eager no-op updater actions. Do not enqueue a closure
    // holding a newly fetched full snapshot when reconciliation keeps current.
    if (accepted !== current) {
      snapshotRef.current = accepted;
      setSnapshot(accepted);
    }
    return accepted;
  };
  const commitOperationSnapshot = (result) => {
    if (!mounted.current) return snapshotRef.current;
    refreshGate.current.begin();
    return commitSnapshot(reconcileOperationSnapshot(snapshotRef.current, result));
  };

  useEffect(() => {
    const event = stdout?.viewportEvent || 'resize';
    const updateViewport = () => setViewport(current => current.columns === stdout?.columns && current.rows === stdout?.rows
      ? current : { columns: stdout?.columns, rows: stdout?.rows });
    stdout?.on?.(event, updateViewport);
    return () => stdout?.off?.(event, updateViewport);
  }, [stdout]);

  const refreshNow = async ({ background = false } = {}) => {
    const requestId = refreshGate.current.begin();
    try {
      const next = await services.loadTuiState();
      if (!mounted.current || !refreshGate.current.isLatest(requestId)) return null;
      commitSnapshot(next);
      setLoaded(true);
      if (background) {
        setMessage((current) => current === '正在连接生产运行时 (Connecting to production runtime...)' || current.startsWith('运行时刷新 (Runtime refresh):') ? '' : current);
      }
      return next;
    } catch (error) {
      if (background && mounted.current && refreshGate.current.isLatest(requestId)) setMessage(`运行时刷新 (Runtime refresh): ${error.message}`);
      if (!background) throw error;
      return null;
    }
  };

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    let timer = null;
    const configuredRefreshIntervalMs = Number(process.env.OPERATOR_TUI_REFRESH_MS || 1500);
    const refreshIntervalMs = Number.isFinite(configuredRefreshIntervalMs)
      ? Math.max(1000, configuredRefreshIntervalMs)
      : 1500;
    const refresh = async () => {
      await refreshNow({ background: true });
      if (!cancelled) timer = setTimeout(refresh, refreshIntervalMs);
    };
    void refresh();
    return () => {
      cancelled = true;
      mounted.current = false;
      refreshGate.current.begin();
      if (timer) clearTimeout(timer);
    };
  }, []);

  const missionRows = missionEntryRows(snapshot);
  const selectedMission = focusedMission(missionRows, selectedMissionId, snapshot.state?.activeMissionId);
  useEffect(() => {
    if (loaded && !missionRows.length) setEntryChoice(1);
  }, [loaded, missionRows.length]);
  const workspaceChanged = openedMissionId && snapshot.state?.activeMissionId !== openedMissionId;
  useEffect(() => {
    if (workspaceChanged && ['dashboard', 'experiences', 'history', 'note', 'doctor', 'details', 'export-details', 'continue-goal'].includes(mode)) {
      setMode('missions');
      setMessage('当前活动任务已变化，请重新选择要打开的 Mission。');
    }
  }, [workspaceChanged, mode]);

  const perform = async (label, operation) => {
    if (operationBusy.current) return;
    operationBusy.current = true;
    setBusy(true);
    setMessage(`${label}...`);
    setReferenceOperation(null);
    setOperationError(null);
    setExportReceipt(null);
    try {
      const result = await operation();
      let displayedResult = result;
      if (result?.state) {
        commitOperationSnapshot(result);
        const refreshed = await refreshNow({ background: true });
        displayedResult = refreshed ? { ...result, ...refreshed } : result;
      } else {
        await refreshNow();
      }
      if (result?.preparingReference || result?.revalidatingReference) {
        setReferenceOperation({ label, missionId: result.missionId || result.state?.activeMissionId,
          runId: result.referencePreparationRunId || result.state?.baseline?.materializer?.runId,
          revalidatingReference: result.revalidatingReference === true });
      }
      setMessage(formatOperationResultMessage(label, displayedResult));
      const exported = operationExportLines(label, result);
      if (exported) {
        setExportReceipt({ missionId: snapshotRef.current.mission?.id, lines: exported });
        setDetailReturnMode(mode); setDetailOffset(0); setMode('export-details');
      }
      return result;
    } catch (error) {
      setOperationError({ error, missionId: error.savedMission?.missionId || snapshot.mission?.id || null });
      if (error.savedMission?.missionId && error.savedMission.state?.activeMissionId === error.savedMission.missionId) {
        commitOperationSnapshot(error.savedMission);
        setMessage(`已保存 ${error.savedMission.missionId} · 启动未确认 · [H] 错误详情 · ${operationErrorMessage(error)}`);
        return { ...error.savedMission, startError: error };
      }
      setMessage(`${operationErrorMessage(error)} · [Ctrl+E]详情 · ${label}`);
      return null;
    } finally {
      operationBusy.current = false;
      setBusy(false);
    }
  };

  const submitGoalContinuation = async () => {
    if (operationBusy.current) return;
    const { oldGoal, missionBudgetMs, ...request } = goalContinuation;
    if (!request.goal.trim() || request.goal.trim() === oldGoal.trim()) return setMessage('请输入与原任务不同的新优化目标。');
    if (snapshotRef.current.state.activeMissionId !== request.missionId) return setMessage('任务已切换，请返回列表重新选择。');
    const created = await perform('创建续接任务', () => services.createMissionContinuation(request));
    if (!created?.missionId) return;
    setOpenedMissionId(created.missionId); setSelectedMissionId(created.missionId); setMode('dashboard');
    await perform('继续新目标', () => services.resumeMission({ expectedMissionId: created.missionId }));
  };

  const submitPublish = async () => {
    const issue = missionConfigurationIssue(draft, formPresentation);
    if (issue) {
      // Local validation never reaches the API; move focus to the first field to fix.
      if (Number.isInteger(issue.fieldIndex)) setFieldIndex(issue.fieldIndex);
      setFormEditor(issue.editor || null);
      if (issue.advancedGroups) setAdvancedGroups(issue.advancedGroups);
      return setFormIssue(issue.message);
    }
    setFormIssue('');
    const result = await perform(missionSubmitLabel(draft), () => services.publishMissionDraft(draft));
    if (result) {
      if (formEditor) setFieldIndex(Math.max(0, missionConfigurationFields(draft, null, formPresentation).indexOf('configurationReview')));
      setFormEditor(null);
      setOpenedMissionId(result.missionId || result.state?.activeMissionId);
      setDraft(({ draftId, draftRevision, ...current }) => current);
      setMode('dashboard');
    }
  };

  const saveConfiguration = async () => {
    setFormIssue('');
    const result = await perform('保存待配置任务', () => services.saveMissionConfigurationDraft(draft));
    if (!result?.draft) return;
    setDraft(createMissionDraft());
    setAdvancedGroups([]);
    setFieldIndex(0);
    setFormEditor(null);
    setSelectedMissionId(result.draft.id);
    setMode('missions');
    setMessage('草稿已保存。选中后按 Enter 继续配置。');
  };

  const sourceOperation = async (operation) => {
    if (operationBusy.current) return;
    operationBusy.current = true;
    setBusy(true);
    setMessage('');
    try { await operation(); }
    catch (error) { setMessage(error.message); }
    finally { operationBusy.current = false; setBusy(false); }
  };
  const browseSourceDirectory = (location) => sourceOperation(async () => {
    const directory = location === ':locations:' ? { path: ':locations:', label: '常用位置', entries: [
      { name: '项目目录', path: process.cwd(), directory: true },
      { name: '用户目录', path: ':home:', directory: true },
      { name: '磁盘 / 根目录', path: ':roots:', directory: true },
      ...(sourceBrowser.recent || []).filter(value => value !== process.cwd()).map(value => ({ name: `最近：${value}`, path: value, directory: true })),
    ] } : await services.listMissionSourceDirectory(location);
    setSourceBrowser(current => ({ ...current, directory, index: 0, actionIndex: -1, review: false,
      recent: directory.path?.startsWith(':') ? current.recent || [] : [directory.path, ...(current.recent || []).filter(value => value !== directory.path)].slice(0, 5) }));
  });
  const showSourcePicker = (purpose = 'sources') => {
    setSourceBrowser(current => ({ ...current, purpose, pendingBaseline: null, index: 0, actionIndex: -1, review: false,
      selections: draft.sourceSelections || [], preview: { files: draft.importedFiles || [],
        totalBytes: (draft.importedFiles || []).reduce((sum, file) => sum + file.size, 0),
        sourcePolicy: draft.sourcePolicy, reviewDigest: draft.sourceReviewDigest,
        excludedFiles: draft.sourceExcludedFiles || [], generatedFiles: draft.sourceGeneratedFiles || [] } }));
    setMode('sources');
    void browseSourceDirectory(sourceBrowser.directory?.path || process.cwd());
  };
  const changeSourceSelection = (selection, review = sourceBrowser.review, includeIgnoredPaths = sourceBrowser.preview?.sourcePolicy?.includeIgnoredPaths || []) => sourceOperation(async () => {
    const preview = await services.previewMissionSources(selection, { includeIgnoredPaths: selection.length ? includeIgnoredPaths : [] });
    setSourceBrowser(current => ({ ...current, selections: preview.selections, preview, review, index: review ? 0 : current.index, actionIndex: -1 }));
  });
  const applySourceSelection = (selection, baseline) => sourceOperation(async () => {
    baseline ??= sourceBrowser.pendingBaseline;
    const includeIgnoredPaths = sourceBrowser.preview?.sourcePolicy?.includeIgnoredPaths || [];
    const checked = await services.previewMissionSources(selection, { includeIgnoredPaths });
    const sameSelection = JSON.stringify(selection) === JSON.stringify(sourceBrowser.selections);
    if (!sameSelection || !sourceBrowser.preview?.reviewDigest || (sourceBrowser.purpose !== 'baseline' && !sourceBrowser.review)) {
      setSourceBrowser(current => ({ ...current, purpose: baseline ? 'sources' : current.purpose,
        pendingBaseline: baseline || current.pendingBaseline, selections: checked.selections, preview: checked, review: true, index: 0, actionIndex: -1 }));
      setMessage('请查看最终纳入、排除和系统生成文件，再确认添加。'); return;
    }
    if (checked.reviewDigest !== sourceBrowser.preview.reviewDigest) throw new Error('素材内容或导入规则已变化，请重新打开清单预览后确认。');
    const next = { ...draft, sourceSelections: checked.selections, importedFiles: checked.files,
      sourcePolicy: checked.sourcePolicy, sourceReviewDigest: checked.reviewDigest,
      sourceExcludedFiles: checked.excludedFiles, sourceGeneratedFiles: checked.generatedFiles };
    const options = missionFieldOptions(next, 'baselineFile').filter(option => option.value);
    if (baseline && !options.some(option => option.value === baseline)) throw new Error('请选择独立 .py 基线，不能使用候选实现入口。');
    next.baselineFile = baseline ?? (options.some(option => option.value === draft.baselineFile) ? draft.baselineFile : '');
    if (baseline) next.baselineMode = 'file';
    setDraft(next); setFormIssue(''); setMessage(''); setMode('publish');
  });

  const showMissionList = () => {
    setSelectedMissionId(selectedMission?.id || null);
    setMode('missions');
    setMessage('');
  };

  const loadMissionPresentation = async () => {
    const ports = [
      [services.loadExecutionSettings, setFormExecutionDocument],
      [services.loadAgentSettings, setFormAgentDocument],
    ];
    await Promise.allSettled(ports.map(async ([read, commit]) => {
      if (typeof read !== 'function') return;
      const document = await read();
      if (mounted.current) commit(previous => Number(previous?.revision) > Number(document?.revision) ? previous : document);
    }));
  };
  useEffect(() => { if (mode === 'publish') void loadMissionPresentation(); }, [mode]);

  const showMissionForm = () => {
    if (draft.draftId) { setDraft(createMissionDraft()); setFieldIndex(0); setFormEditor(null); setAdvancedGroups([]); }
    setFormReturnMode(mode);
    setMode('publish');
    setMessage('');
    setFormIssue('');
  };

  const openMission = async () => {
    if (!loaded) return setMessage('正在读取任务，请稍候。');
    if (!selectedMission) return setMessage('还没有 Mission，按 N 创建新任务。');
    const id = selectedMission.id;
    if (selectedMission.kind === 'draft') {
      const result = await perform('打开待配置任务', () => services.loadMissionConfigurationDraft(id));
      if (result?.draft) {
        setDraft({ ...createMissionDraft({ recommendedTests: false }), ...result.draft.form,
          ...(!Object.hasOwn(result.draft.form, 'acceptancePolicyMode') ? { acceptancePolicyMode: 'legacy' } : {}),
          draftId: id, draftRevision: result.draft.revision });
        setFieldIndex(0); setFormEditor(null); setFormIssue(''); setMessage('');
        setAdvancedGroups([]);
        setFormReturnMode('missions'); setMode('publish');
      }
      return;
    }
    const result = await perform('打开 Mission', () => services.selectMission(id));
    if (result) {
      setOpenedMissionId(id);
      setMessage('');
      setMode('dashboard');
    }
  };

  const submitNote = async () => {
    if (!snapshot.mission) return setMessage('当前没有活动任务 (No active mission).');
    if (noteDraft.trim().length < 2) return setMessage('反馈至少需要 2 个字符 (Feedback must contain at least 2 characters).');
    const result = await perform('添加人工反馈 (Add human feedback)', () => services.addHumanFeedback(noteDraft));
    if (result) {
      setNoteDraft('');
      setMode('dashboard');
    }
  };

  const showDoctor = async () => {
    if (operationBusy.current) return;
    operationBusy.current = true;
    setBusy(true);
    setMessage('正在诊断当前后端 (Checking configured backend...)');
    try {
      setDoctorResult(await services.runDoctor());
      setDetailOffset(0);
      setMode('doctor');
      setMessage('');
    } catch (error) {
      setDoctorResult({ status: 'failed', error, checks: {} });
      setMode('doctor');
    } finally {
      operationBusy.current = false;
      setBusy(false);
    }
  };

  const knowledgeOperation = async (operation) => {
    if (operationBusy.current) return;
    operationBusy.current = true; setBusy(true); setMessage('');
    try { await operation(); }
    catch (error) {
      setOperationError({ error, missionId: snapshot.mission?.id || null });
      setMessage(`${error.code || '知识操作失败'}：${operationErrorMessage(error)}`);
      if (error.status === 409 || error.code === 'KNOWLEDGE_FILE_CHANGED') setKnowledge(current => ({ ...current, import: current.import ? { ...current.import, stale: true } : current.import }));
    }
    finally { operationBusy.current = false; setBusy(false); }
  };
  const knowledgeProjectId = () => experienceResult?.projectId || snapshot.mission?.projectId || snapshot.state?.activeProjectId;
  const refreshKnowledgeList = async (filters = knowledge.filters, projectId = knowledgeProjectId()) => {
    const result = await services.loadProjectExperiences(projectId, filters);
    setExperienceResult({ ...result, projectId, selectionLines: roundExperienceLines(snapshot) });
    setKnowledge(current => ({ ...current, filters, catalog: snapshot.state?.projects || [], index: Math.min(current.index, Math.max(0, (result.experiences || []).length - 1)) }));
    return result;
  };
  const showExperiences = () => knowledgeOperation(async () => {
    const projectId = snapshot.mission?.projectId || snapshot.state?.activeProjectId;
    if (!projectId) throw new Error('请先选择现有项目。');
    await refreshKnowledgeList({}, projectId);
    setKnowledge(current => ({ ...current, view: 'list', index: 0, filters: {}, editor: null, detail: null, import: null, probe: null }));
    setExperienceOffset(0); setMode('experiences');
  });
  const openKnowledge = (id, version) => knowledgeOperation(async () => {
    const [result, inventory] = await Promise.all([
      services.getProjectExperience(knowledgeProjectId(), id, version === undefined ? {} : { version }),
      services.loadProjectExperiences(knowledgeProjectId()),
    ]);
    if (!result?.experience || result.experience.id !== id || version !== undefined && result.experience.version !== version) throw new Error('知识详情回执身份不一致。');
    setKnowledge(current => ({ ...current, view: 'detail', detail: result.experience, detailRecords: inventory.experiences || [],
      headVersion: version === undefined ? result.experience.version : current.headVersion }));
    setExperienceOffset(0);
  });
  const beginKnowledgeEditor = (kind) => {
    const record = knowledge.detail;
    if (['revise', 'annotation'].includes(kind) && record?.projectId !== knowledgeProjectId()) return setMessage('跨项目共享条目只读；请在其所属项目维护。');
    if (['revise', 'annotation'].includes(kind) && record?.version !== knowledge.headVersion) return setMessage('历史版本只读；按 ] 返回较新版本，或 R 读取最新版。');
    if (kind === 'revise' && record?.kind !== 'guidance') return setMessage('仅知识建议支持标题与内容修订；运行观察和反馈保留原始内容。');
    if (kind === 'annotation' && record?.kind !== 'guidance') return setMessage('请选择要注释的知识建议。');
    const project = snapshot.state?.projects?.find(item => item.id === knowledgeProjectId());
    const values = kind === 'filters' ? { ...knowledge.filters } : kind === 'revise' ? { title: record.title, content: record.content }
      : kind === 'annotation' ? { category: 'proposal', title: '', content: '' }
        : kind === 'access' ? { allowedProjectIds: (project?.knowledgeAccess?.allowedProjectIds || []).join(', ') }
          : { path: kind === 'import' ? knowledge.import?.file?.path || '' : knowledge.probeFile?.path || '' };
    setKnowledge(current => ({ ...current, editor: { kind, index: 0, values, projectUpdatedAt: project?.updatedAt } }));
    setExperienceOffset(0); setMessage('');
  };
  const previewKnowledgeFile = async (location) => {
    const file = await services.readKnowledgeMaterialFile(location);
    const preview = await services.previewKnowledgeImport(knowledgeProjectId(), file.value);
    if (!preview?.previewDigest || !Array.isArray(preview.actions)) throw new Error('导入预览回执不完整；没有应用任何材料。');
    setKnowledge(current => ({ ...current, view: 'import', editor: null, import: { file, preview, stale: false } }));
    setExperienceOffset(0);
  };
  const submitKnowledgeEditor = () => knowledgeOperation(async () => {
    const editor = knowledge.editor;
    if (!editor) return;
    const fields = knowledgeEditorFields[editor.kind];
    if (editor.index < fields.length - 1) { setKnowledge(current => ({ ...current, editor: { ...editor, index: editor.index + 1 } })); return; }
    const values = editor.values, projectId = knowledgeProjectId(), record = knowledge.detail;
    if (editor.kind === 'filters') {
      const filters = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]).filter(([, value]) => value));
      await refreshKnowledgeList(filters);
      setKnowledge(current => ({ ...current, view: 'list', editor: null, index: 0 }));
    } else if (editor.kind === 'import') await previewKnowledgeFile(values.path);
    else if (editor.kind === 'probe') {
      const file = await services.readKnowledgeMaterialFile(values.path, { maximumBytes: 64_000 });
      const result = await services.probeProjectKnowledge(projectId, file.value);
      setKnowledge(current => ({ ...current, view: 'probe', editor: null, probe: result, probeFile: file, probeMissionId: null }));
    } else if (editor.kind === 'access') {
      const allowedProjectIds = [...new Set(values.allowedProjectIds.split(',').map(item => item.trim()).filter(Boolean))];
      if (!editor.projectUpdatedAt) throw new Error('缺少项目配置版本，请返回刷新后重试。');
      await services.configureKnowledgeAccess(projectId, allowedProjectIds, { expectedUpdatedAt: editor.projectUpdatedAt });
      await refreshNow(); await refreshKnowledgeList();
      setKnowledge(current => ({ ...current, editor: null })); setMessage('读取授权已保存；对方知识仍须明确共享。');
    } else if (editor.kind === 'revise') {
      const result = await services.updateProjectExperience(projectId, record.id, { title: values.title, content: values.content }, { expectedVersion: record.version });
      await refreshKnowledgeList();
      setKnowledge(current => ({ ...current, editor: null, detail: result.experience, headVersion: result.experience.version }));
      setMessage('修订已追加版本，旧冻结上下文保留。');
    } else if (editor.kind === 'annotation') {
      await services.annotateKnowledge(projectId, { title: values.title, content: values.content, scope: record.scope, author: 'local-maintainer',
        feedback: { schemaVersion: 'operator-studio.knowledge-feedback/v1', type: 'manual', category: values.category.trim(), knowledge: [{ id: record.id, version: record.version }] } });
      const inventory = await refreshKnowledgeList({}); setKnowledge(current => ({ ...current, view: 'detail', editor: null, detailRecords: inventory.experiences || [] }));
      setMessage('人工注释已保存；未产生实测或因果资格。');
    }
    setExperienceOffset(0);
  });
  const mutateKnowledge = (patch) => knowledgeOperation(async () => {
    const record = knowledge.detail;
    if (record?.projectId !== knowledgeProjectId()) throw new Error('跨项目共享条目只读；请在其所属项目维护。');
    if (!record || record.version !== knowledge.headVersion) throw new Error('历史版本只读，请先读取最新版。');
    const result = await services.updateProjectExperience(knowledgeProjectId(), record.id, patch, { expectedVersion: record.version });
    if (!result.experience) throw new Error('维护回执缺少知识版本，请显式刷新核实。');
    await refreshKnowledgeList();
    setKnowledge(current => ({ ...current, detail: result.experience, headVersion: result.experience.version }));
    setMessage(patch.visibility === 'shared' ? '共享已通过后端独立材料审查。' : '维护已保存；历史版本保留。');
  });
  const applyKnowledgePreview = () => knowledgeOperation(async () => {
    const pending = knowledge.import;
    if (!pending || pending.stale) throw new Error('当前预览不可应用，请按 R 重新预览。');
    const currentFile = await services.readKnowledgeMaterialFile(pending.file.path);
    if (currentFile.digest !== pending.file.digest) throw Object.assign(new Error('材料内容已变化，请按 R 重新预览。'), { code: 'KNOWLEDGE_FILE_CHANGED' });
    const result = await services.applyKnowledgeImport(knowledgeProjectId(), pending.file.value, pending.preview);
    await refreshKnowledgeList();
    setKnowledge(current => ({ ...current, import: { ...current.import, stale: true, applied: true } }));
    setMessage(`已应用：新增 ${result.created ?? '--'}，更新 ${result.updated ?? '--'}，无变化 ${result.unchanged ?? '--'}。再次应用须重新预览。`);
  });
  const probeCurrentMission = () => knowledgeOperation(async () => {
    if (!snapshot.mission?.id || snapshot.mission.projectId !== knowledgeProjectId()) throw new Error('当前项目没有可试查的活动 Mission，请导入明确查询文件。');
    const probe = await services.probeProjectKnowledge(knowledgeProjectId(), { missionId: snapshot.mission.id, roundId: 'knowledge-probe' });
    setKnowledge(current => ({ ...current, view: 'probe', probe, probeFile: null, probeMissionId: snapshot.mission.id, editor: null })); setExperienceOffset(0);
  });

  const showHistory = async () => {
    const missionId = snapshot.mission?.id;
    if (!missionId || operationBusy.current) return;
    operationBusy.current = true; setBusy(true); setMessage('正在读取完整轨迹…');
    try {
      const document = assertMissionHistory(await services.loadMissionHistory(missionId), missionId);
      setHistoryDocument(document); setHistoryOffset(0); setMode('history'); setMessage('');
    } catch (error) { setMessage(`读取轨迹失败：${error.message}`); }
    finally { operationBusy.current = false; setBusy(false); }
  };

  const exportLines = exportReceipt && exportReceipt.missionId === snapshot.mission?.id ? exportReceipt.lines : [];
  const detailLines = mode === 'export-details' ? exportLines : mode === 'reference-details' ? referencePreparationLines(snapshot) : mode === 'doctor' ? doctorFeedbackLines(doctorResult) : [
    ...(operationError && (!operationError.missionId || operationError.missionId === snapshot.mission?.id) ? operationErrorLines(operationError.error) : []),
    ...exportLines,
    ...operationalDetailLines(deriveTuiViewModel(snapshot)),
  ];
  const readExecutionSettings = async ({ opening = false } = {}) => {
    if (operationBusy.current) return;
    operationBusy.current = true; setBusy(true);
    const discoverySupported = typeof services.discoverExecutionBackends === 'function';
    if (opening) { setExecutionSettingsReturnMode(mode); setExecutionSettings({ ...createExecutionSettingsState(), discoverySupported }); setMode('execution-settings'); }
    try {
      const document = await services.loadExecutionSettings();
      if (!mounted.current) return;
      setFormExecutionDocument(document);
      setExecutionSettings(current => opening ? { ...createExecutionSettingsState(document), discoverySupported } : { ...current, document, needsRefresh: false,
        message: '已刷新版本；当前输入已保留，请核对后保存。', error: false });
      if (discoverySupported) {
        const availability = await services.discoverExecutionBackends({ pythonExecutable: opening ? document.settings.pythonExecutable : executionSettings.settings.pythonExecutable });
        if (mounted.current) setExecutionSettings(current => ({ ...current, availability, inspection: null, noteOffset: 0,
          message: '自动检测完成，选择后端后会带入匹配的 Python 环境。', error: false }));
      }
    } catch (error) { if (mounted.current) setExecutionSettings(current => ({ ...current, ...(discoverySupported ? { availability: null } : {}), error: true, message: `读取失败：${feedbackText(error.message)}` })); }
    finally { operationBusy.current = false; if (mounted.current) setBusy(false); }
  };
  const inspectExecutionSettings = async () => {
    if (operationBusy.current) return;
    operationBusy.current = true; setBusy(true);
    try {
      if (typeof services.discoverExecutionBackends === 'function') {
        const availability = await services.discoverExecutionBackends({ pythonExecutable: executionSettings.settings.pythonExecutable });
        if (mounted.current) setExecutionSettings(current => ({ ...current, availability, inspection: null, noteOffset: 0,
          error: false, message: '自动检测完成；列表只提供可选的本机后端。' }));
        return;
      }
      const inspection = await services.inspectExecutionSettings({ pythonExecutable: executionSettings.settings.pythonExecutable });
      if (mounted.current) setExecutionSettings(current => ({ ...current, inspection, noteOffset: 0, error: false,
        message: inspection.torch?.cudaBuild === true ? '软件元数据检查完成；尚未通过 GPU 实测准入。' : '检查完成：当前 Python 不能执行本机 GPU 迭代。' }));
    } catch (error) { if (mounted.current) setExecutionSettings(current => ({ ...current, inspection: null,
      ...(typeof services.discoverExecutionBackends === 'function' ? { availability: null } : {}), error: true, message: `检查失败：${feedbackText(error.message)}` })); }
    finally { operationBusy.current = false; if (mounted.current) setBusy(false); }
  };
  const saveExecutionSettings = async () => {
    if (operationBusy.current || !executionSettings.document?.editable) return;
    if (executionSettings.needsRefresh) return setExecutionSettings(current => ({ ...current, error: true, message: '配置已变化；Ctrl+R 刷新后重试，输入已保留。' }));
    if (executionSettings.discoverySupported && executionSettings.settings.backendId === 'local-shared-gpu') {
      const backend = executionSettings.availability?.backends.find(item => item.backendId === 'local-shared-gpu');
      const python = executionSettings.availability?.environments.find(item => item.pythonExecutable === executionSettings.settings.pythonExecutable && item.available);
      if (!backend?.available || !python) return setExecutionSettings(current => ({ ...current, error: true,
        message: backend?.reason || '请先检测并选择列表中的 CUDA Python 环境。' }));
    }
    operationBusy.current = true; setBusy(true);
    try {
      const document = await services.saveExecutionSettings({ settings: executionSettings.settings, expectedRevision: executionSettings.document.revision });
      if (mounted.current) { setFormExecutionDocument(document); setExecutionSettings(current => ({ ...current, document, settings: { ...document.settings }, error: false,
        message: document.hotApplySupported && document.application?.status === 'pending'
          ? `已保存，目标后端占用：${document.application.reason}；空闲后再次保存即可应用。`
          : document.hotApplySupported && (document.application?.status === 'applied'
            || document.effective?.backendId === document.settings.backendId && document.effective?.pythonExecutable === document.settings.pythonExecutable)
            ? '已保存并生效，无需重开。'
            : document.restartRequired ? '已保存；退出后重开生效。已有任务保持原执行模式。' : '已保存，当前执行配置一致。' }));
      }
    } catch (error) { if (mounted.current) setExecutionSettings(current => ({ ...current, needsRefresh: error.status === 409 && error.code === 'EXECUTION_SETTINGS_REVISION_CONFLICT',
      error: true, message: `保存失败：${feedbackText(error.message)} · 输入已保留。` })); }
    finally { operationBusy.current = false; if (mounted.current) setBusy(false); }
  };
  const readAgentSettings = async ({ opening = false } = {}) => {
    if (operationBusy.current) return;
    operationBusy.current = true;
    setBusy(true);
    if (opening) {
      setAgentSettingsReturnMode(mode);
      setAgentSettings({ document: null, settings: agentSettingsValues(), fieldIndex: 0, message: '', error: false, needsRefresh: false, saved: false });
      setMode('agent-settings');
    }
    try {
      const document = await services.loadAgentSettings();
      if (!mounted.current) return;
      setFormAgentDocument(document);
      setAgentSettings(current => ({ ...current, document,
        settings: opening ? agentSettingsValues(document.settings) : refreshAgentSettingsDraft(current.settings, current.document, document),
        message: opening ? '' : '已刷新；未提交的修改已保留，请核对后保存。', error: false, needsRefresh: false, saved: false }));
    } catch (error) {
      if (mounted.current) setAgentSettings(current => ({ ...current, error: true, message: `读取失败：${feedbackText(error.message)} · Ctrl+R 重试` }));
    } finally {
      operationBusy.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const saveAgentSettings = async () => {
    if (operationBusy.current || !agentSettings.document?.editable) return;
    if (agentSettings.needsRefresh) {
      setAgentSettings(current => ({ ...current, error: true, message: '配置已变化；先按 Ctrl+R 刷新，核对后重试。输入已保留。' }));
      return;
    }
    operationBusy.current = true;
    setBusy(true);
    try {
      const document = await services.saveAgentSettings({ settings: agentSettings.settings, expectedRevision: agentSettings.document.revision });
      if (!mounted.current) return;
      setFormAgentDocument(document);
      setAgentSettings({ document, settings: agentSettingsValues(document.settings), fieldIndex: agentSettingsFields(document.settings, document).length - 1,
        message: document.restartRequired ? '已保存。按 Q 退出，再次打开后生效。' : '已保存，当前请求配置一致。', error: false, needsRefresh: false, saved: true });
    } catch (error) {
      const conflict = error.status === 409;
      if (mounted.current) setAgentSettings(current => ({ ...current, error: true, needsRefresh: conflict,
        message: conflict ? '配置已变化；Ctrl+R 刷新后重试。输入已保留。' : `保存失败：${feedbackText(error.message)} · 输入已保留。` }));
    } finally {
      operationBusy.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const readAgentConnections = async ({ opening = false } = {}) => {
    if (operationBusy.current) return;
    if (typeof services.loadAgentConnections !== 'function') return readAgentSettings({ opening });
    operationBusy.current = true;
    setBusy(true);
    if (opening) {
      setAgentConnectionsReturnMode(mode);
      setAgentConnections(createAgentConnectionsState());
      setMode('agent-connections');
    }
    try {
      const document = await services.loadAgentConnections();
      if (!mounted.current) return;
      setAgentConnections(current => {
        const rows = agentConnectionProviderRows(document, opening ? '' : current.query);
        const preferred = rows.findIndex(row => row.kind === 'provider' && row.id === 'deepseek');
        return { ...current, document, index: opening ? Math.max(0, preferred) : Math.min(current.index, Math.max(0, rows.length - 1)),
          message: opening ? '' : '服务商与连接已刷新。', error: false };
      });
    } catch (error) {
      if (mounted.current) setAgentConnections(current => ({ ...current, error: true, message: agentConnectionError('读取服务商', error) }));
    } finally {
      operationBusy.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const connectAgentProvider = async () => {
    if (operationBusy.current || agentConnections.document?.editable !== true) return;
    const provider = agentConnectionProvider(agentConnections);
    if (!provider) return;
    if (!agentConnections.apiKey.trim()) {
      setAgentConnections(current => ({ ...current, fieldIndex: 0, error: true, message: '请粘贴 API Key，再按 Enter 继续。' }));
      return;
    }
    if (provider.customBaseUrl && !agentConnections.baseUrl.trim()) {
      setAgentConnections(current => ({ ...current, fieldIndex: 1, error: true, message: '请填写服务地址，再按 Enter 继续。' }));
      return;
    }
    operationBusy.current = true; setBusy(true);
    try {
      const connection = await services.connectAgentProvider({ providerId: provider.id, apiKey: agentConnections.apiKey.trim(),
        ...(provider.customBaseUrl ? { baseUrl: agentConnections.baseUrl.trim() } : {}) });
      if (!mounted.current) return;
      setAgentConnections(current => ({ ...current, document: { ...current.document,
        connections: [...(current.document.connections || []).filter(item => item.id !== connection.id), connection] },
        connection, step: 'models', query: '', index: 0, apiKey: '', message: '模型目录已读取。选择模型后按 Enter 使用。', error: false }));
    } catch (error) {
      if (mounted.current) setAgentConnections(current => ({ ...current, error: true, message: agentConnectionError('连接', error) }));
    } finally { operationBusy.current = false; if (mounted.current) setBusy(false); }
  };
  const refreshAgentConnection = async () => {
    if (operationBusy.current || agentConnections.document?.editable !== true || !agentConnections.connection) return;
    operationBusy.current = true; setBusy(true);
    try {
      const connection = await services.refreshAgentConnectionModels(agentConnections.connection.id);
      if (!mounted.current) return;
      setAgentConnections(current => ({ ...current, connection, query: '', index: 0, error: false, message: '模型目录已刷新。',
        document: { ...current.document, connections: (current.document.connections || []).map(item => item.id === connection.id ? connection : item) } }));
    } catch (error) {
      if (mounted.current) setAgentConnections(current => ({ ...current, error: true, message: agentConnectionError('刷新模型', error) }));
    } finally { operationBusy.current = false; if (mounted.current) setBusy(false); }
  };
  const useAgentConnectionModel = async model => {
    if (operationBusy.current || agentConnections.document?.editable !== true || !agentConnections.connection) return;
    operationBusy.current = true; setBusy(true);
    try {
      const result = await services.useAgentConnectionModel({ connectionId: agentConnections.connection.id, modelId: model.id });
      if (!mounted.current) return;
      setAgentConnections(current => ({ ...current, step: 'result', error: false, message: '',
        result: { applied: result.applied === true, modelId: model.id, modelName: model.name || model.id } }));
    } catch (error) {
      if (mounted.current) setAgentConnections(current => ({ ...current, error: true, message: agentConnectionError('选择模型', error) }));
    } finally { operationBusy.current = false; if (mounted.current) setBusy(false); }
  };
  const showDetails = () => { setDetailReturnMode(mode); setDetailOffset(0); setMode('details'); };
  useInput((input, key) => {
    if (key.escape) {
      if (operationBusy.current) return;
      if (mode === 'execution-settings') { setMode(executionSettingsReturnMode); return; }
      if (mode === 'agent-settings') { setMode(agentSettingsReturnMode); return; }
      if (mode === 'agent-connections') {
        if (agentConnections.step === 'providers') { setAgentConnections(createAgentConnectionsState()); setMode(agentConnectionsReturnMode); }
        else if (agentConnections.step === 'result') setAgentConnections(current => ({ ...current, step: 'models', message: '', error: false }));
        else setAgentConnections(current => ({ ...current, step: 'providers', query: '', index: 0, apiKey: '', message: '', error: false }));
        return;
      }
      if (mode === 'experiences') {
        if (knowledge.editor) { setKnowledge(current => ({ ...current, editor: null })); setExperienceOffset(0); return; }
        if (knowledge.view !== 'list') { setKnowledge(current => ({ ...current, view: 'list' })); setExperienceOffset(0); return; }
        setMode(snapshot.mission ? 'dashboard' : 'missions'); return;
      }
      if (mode === 'details' || mode === 'reference-details' || mode === 'export-details') { setMode(detailReturnMode); return; }
      if (mode === 'sources') {
        setMode('publish'); setMessage('');
      }
      else if (mode === 'home') exit();
      else if (mode === 'missions') { setMode('home'); setMessage(''); }
      else if (mode === 'publish' && formEditor) {
        const edited = editMissionConfiguration({ draft, fieldIndex, editor: formEditor, key, presentation: formPresentation });
        setFormEditor(edited.editor); setFieldIndex(edited.fieldIndex); setFormIssue(''); setMessage('');
        if (edited.advancedGroups) setAdvancedGroups(edited.advancedGroups);
      }
      else if (mode === 'publish') { setMode(formReturnMode); setMessage(''); }
      else if (mode === 'dashboard') showMissionList();
      else setMode('dashboard');
      return;
    }
    if (mode === 'execution-settings') {
      if (operationBusy.current) return;
      const edited = editExecutionSettings(executionSettings, input, key);
      if (edited.action === 'reload') return void readExecutionSettings();
      if (edited.action === 'inspect') return void inspectExecutionSettings();
      if (edited.action === 'save') return void saveExecutionSettings();
      setExecutionSettings(edited.state); return;
    }
    if (mode === 'agent-connections') {
      if (operationBusy.current) return;
      if (input === 'E' && ['providers', 'result'].includes(agentConnections.step) && typeof services.loadExecutionSettings === 'function') return void readExecutionSettings({ opening: true });
      if (input === 'A' && agentConnections.step !== 'connect') return void readAgentSettings({ opening: true });
      if ((input === 'R' || key.ctrl && input === 'r') && agentConnections.step !== 'connect' && agentConnections.step !== 'result') {
        return void (agentConnections.step === 'models' ? refreshAgentConnection() : readAgentConnections());
      }
      if (agentConnections.step === 'result') {
        if (key.return) setAgentConnections(current => ({ ...current, step: 'providers', query: '', index: 0, message: '', error: false }));
        return;
      }
      if (agentConnections.step === 'connect') {
        if (agentConnections.document?.editable !== true) return;
        const fields = agentConnectionFields(agentConnectionProvider(agentConnections));
        if (key.upArrow || key.downArrow || key.tab) {
          setAgentConnections(current => ({ ...current, fieldIndex: agentConnectionMove(current.fieldIndex, fields.length, input, key, 1) }));
          return;
        }
        const field = fields[agentConnections.fieldIndex];
        if (key.return) {
          if (field?.type === 'action') return void connectAgentProvider();
          setAgentConnections(current => ({ ...current, fieldIndex: Math.min(fields.length - 1, current.fieldIndex + 1) }));
          return;
        }
        if (field && field.type !== 'action') setAgentConnections(current => ({ ...current,
          [field.key]: agentConnectionInput(current[field.key], input, key, field.maximum) }));
        return;
      }
      const rows = agentConnectionRows(agentConnections);
      if (key.upArrow || key.downArrow || key.pageUp || key.pageDown || key.tab) {
        setAgentConnections(current => ({ ...current, index: agentConnectionMove(current.index, rows.length, input, key, agentConnectionCapacity(viewport)) }));
        return;
      }
      if (key.return) {
        const selected = rows[agentConnections.index];
        if (!selected) return;
        if (agentConnections.step === 'models') return void useAgentConnectionModel(selected.model);
        if (selected.kind === 'connection') {
          setAgentConnections(current => ({ ...current, step: 'models', connection: selected.connection, query: '', index: 0, apiKey: '', message: '模型目录已读取。', error: false }));
          return;
        }
        if (agentConnections.document?.editable !== true) return;
        setAgentConnections(current => ({ ...current, step: 'connect', providerId: selected.providerId, baseUrl: selected.provider.baseUrl || '',
          apiKey: '', fieldIndex: 0, message: '', error: false }));
        return;
      }
      const query = agentConnectionInput(agentConnections.query, input, key);
      if (query !== agentConnections.query) setAgentConnections(current => ({ ...current, query, index: 0 }));
      return;
    }
    if (mode === 'agent-settings') {
      if (operationBusy.current) return;
      if (key.ctrl && input === 'r') return void readAgentSettings();
      const field = agentSettingsFields(agentSettings.settings, agentSettings.document)[agentSettings.fieldIndex];
      if (input === 'q' && agentSettings.saved && field?.type !== 'text') return exit();
      if (!agentSettings.document?.editable) {
        if (key.tab || key.upArrow || key.downArrow || key.return) {
          const edited = editAgentSettings({ ...agentSettings, input, key });
          setAgentSettings(current => ({ ...current, fieldIndex: edited.fieldIndex }));
        }
        return;
      }
      const edited = editAgentSettings({ ...agentSettings, input, key });
      if (edited.save) return void saveAgentSettings();
      setAgentSettings(current => ({ ...current, settings: edited.settings, fieldIndex: edited.fieldIndex,
        saved: edited.settings === current.settings ? current.saved : false }));
      return;
    }
    if (!operationBusy.current && ((mode === 'home' || mode === 'missions') && input.toLowerCase() === 's'
      || mode === 'dashboard' && key.ctrl && input === 's')) return void readAgentConnections({ opening: true });
    if ((mode === 'publish' || mode === 'dashboard' || mode === 'continue-goal') && key.ctrl && input === 'e' && (operationError || exportReceipt)) {
      if (!operationBusy.current) showDetails();
      return;
    }
    if (mode === 'details' || mode === 'doctor' || mode === 'reference-details' || mode === 'export-details') {
      const capacity = detailCapacity(viewport);
      const last = Math.max(0, physicalDetailLines(detailLines, viewport).length - capacity);
      const step = key.downArrow ? 1 : key.upArrow ? -1 : key.pageDown ? capacity : key.pageUp ? -capacity : 0;
      if (step) setDetailOffset(current => Math.max(0, Math.min(last, current + step)));
      return;
    }
    if (mode === 'home' || mode === 'missions') {
      if (operationBusy.current) return;
      if (input === 'k' && snapshot.state?.activeProjectId) return void showExperiences();
      if (input === 'q') return exit();
      if (input === 'n' || input === 'p' || (mode === 'home' && input === '2')) return showMissionForm();
      if (mode === 'home') {
        if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow || key.tab) setEntryChoice((current) => 1 - current);
        if (input === '1' || (key.return && entryChoice === 0)) showMissionList();
        if (key.return && entryChoice === 1) showMissionForm();
      } else {
        const index = Math.max(0, missionRows.findIndex((row) => row.id === selectedMission?.id));
        const step = key.upArrow ? -1 : key.downArrow ? 1 : key.pageUp ? -5 : key.pageDown ? 5 : 0;
        const next = Math.max(0, Math.min(missionRows.length - 1, index + step));
        if (step) setSelectedMissionId(missionRows[next]?.id || null);
        if (key.return) void openMission();
      }
      return;
    }
    if (workspaceChanged && !['publish', 'sources'].includes(mode)) return;
    if (mode === 'sources') {
      if (operationBusy.current) return;
      const { directory, index, selections, preview, review, purpose, actionIndex = -1 } = sourceBrowser;
      const baselineOptions = missionFieldOptions(draft, 'baselineFile');
      const actions = sourcePickerActions(purpose);
      if (key.tab) return setSourceBrowser(current => ({ ...current, actionIndex: ((actionIndex + 1 + (key.shift ? -1 : 1) + actions.length + 1) % (actions.length + 1)) - 1 }));
      if (actionIndex >= 0 && (key.leftArrow || key.rightArrow)) return setSourceBrowser(current => ({ ...current, actionIndex: (actionIndex + (key.leftArrow ? -1 : 1) + actions.length) % actions.length }));
      if (actionIndex >= 0 && key.return) {
        const action = actions[actionIndex][0];
        if (action === 'cancel') return setMode('publish');
        if (action === 'clear') { setDraft(current => ({ ...current, baselineFile: '' })); return setMode('publish'); }
        if (action === 'locations') return void browseSourceDirectory(':locations:');
        if (action === 'review' && purpose !== 'baseline') return void changeSourceSelection(selections, true);
        if (action === 'files' || action === 'review') return setSourceBrowser(current => ({ ...current, review: action === 'review', index: 0, actionIndex: -1 }));
        if (action === 'apply') return void applySourceSelection(selections);
        if (action === 'folder') {
          if (!directory?.path || directory.path.startsWith(':')) return setMessage('请先进入要添加的文件夹。');
          return void changeSourceSelection([...new Set([...selections, directory.path])], true);
        }
      }
      // Keep existing shortcuts as optional accelerators, never as the only confirmation.
      if (key.ctrl && input === 's' && purpose !== 'baseline') return void applySourceSelection(selections);
      if (key.ctrl && input === 'r') return void browseSourceDirectory(':roots:');
      if (key.ctrl && input === 'u' && purpose !== 'baseline') return void changeSourceSelection([]);
      if (key.backspace && directory?.parent) return void browseSourceDirectory(directory.parent);
      const entries = sourcePickerRows({ ...sourceBrowser, baselineOptions });
      const step = key.upArrow ? -1 : key.downArrow ? 1 : key.pageUp ? -sourcePickerCapacity(viewport) : key.pageDown ? sourcePickerCapacity(viewport) : 0;
      if (step) return setSourceBrowser(current => ({ ...current, actionIndex: -1, index: Math.max(0, Math.min(entries.length - 1, index + step)) }));
      const entry = entries[index];
      if (!entry || actionIndex >= 0) return;
      if (key.return && entry.directory) return void browseSourceDirectory(entry.path);
      if (purpose === 'baseline' && key.return) {
        if (entry.disabled) return setMessage('run.py 是候选实现入口，不能作为独立基线。');
        if (entry.baseline) return void applySourceSelection(selections, entry.path);
        const parent = inheritedSourceSelection(selections, entry.path);
        const baseline = parent ? path.relative(parent, entry.path).split(path.sep).join('/') : path.basename(entry.path);
        return void applySourceSelection(parent || selections.includes(entry.path) ? selections : [...selections, entry.path], baseline);
      }
      if (purpose === 'baseline') return;
      if (review) {
        if ((key.return || input === ' ') && (entry.excluded || entry.includedIgnored)) {
          if (entry.excluded && !entry.canInclude) return setMessage(entry.reason || '此文件不允许进入模型任务或导出。');
          const included = preview.sourcePolicy?.includeIgnoredPaths || [];
          return void changeSourceSelection(selections, true, entry.includedIgnored
            ? included.filter(value => value !== entry.path) : [...new Set([...included, entry.path])]);
        }
        if (key.return && entry.remove) return void changeSourceSelection(selections.filter(value => value !== entry.path), true);
        return;
      }
      if ((input === ' ' || key.return) && !entry.parent) {
        if (entry.directory) return setMessage('请进入文件夹，再选择“使用当前文件夹”查看导入清单。');
        if (inheritedSourceSelection(selections, entry.path)) return setMessage('此文件由文件夹导入；在“已选清单”移除对应来源后可单独选择。');
        return void changeSourceSelection(selections.includes(entry.path) ? selections.filter(item => item !== entry.path) : [...selections, entry.path]);
      }
      return;
    }
    if (mode === 'publish') {
      if (operationBusy.current) return;
      if (key.ctrl && input === 's' && draft.mode === 'generic' && draft.inputMode === 'form' && draft.sourceMode === 'managed') return void saveConfiguration();
      const edited = editMissionConfiguration({ draft, fieldIndex, editor: formEditor, input, key, viewport, presentation: formPresentation });
      if (edited.openExecutionSettings) {
        if (typeof services.loadExecutionSettings !== 'function') return setFormIssue('当前连接不支持执行环境配置。');
        return void readExecutionSettings({ opening: true });
      }
      if (edited.openAgentSettings) return void readAgentConnections({ opening: true });
      if (edited.advancedGroups) setAdvancedGroups(edited.advancedGroups);
      if (edited.browseSources) return showSourcePicker(edited.browseBaseline ? 'baseline' : 'sources');
      if (edited.submit) return void submitPublish();
      if (edited.issue) setFormIssue(edited.issue);
      else if (edited.draft !== draft) setFormIssue(''); // live field status takes over after an edit
      setDraft(edited.draft);
      setFieldIndex(edited.fieldIndex);
      setFormEditor(edited.editor);
      return;
    }
    if (mode === 'history') {
      if (operationBusy.current || workspaceChanged) return;
      if (key.tab || /^[1-5]$/.test(input)) {
        setHistorySection(key.tab ? (historySection + (key.shift ? historySections.length - 1 : 1)) % historySections.length : Number(input) - 1);
        setHistoryOffset(0); return;
      }
      if (input === 'r') return void showHistory();
      if (input === 'e') return void perform('导出当前轨迹快照', async () => ({ path: await services.exportMissionHistory(snapshot.mission.id, historyDocument) }));
      const capacity = historyCapacity(viewport);
      const last = Math.max(0, missionHistoryLines(historyDocument, historySection).length - capacity);
      const step = key.downArrow ? 1 : key.upArrow ? -1 : key.pageDown ? capacity : key.pageUp ? -capacity : 0;
      if (step) setHistoryOffset(current => Math.max(0, Math.min(last, current + step)));
      return;
    }
    if (mode === 'experiences') {
      if (operationBusy.current || workspaceChanged) return;
      if (knowledge.editor) {
        if (key.return) return void submitKnowledgeEditor();
        setKnowledge(current => ({ ...current, editor: editKnowledgeField(current.editor, input, key) })); return;
      }
      const records = experienceResult?.experiences || [];
      const record = records[knowledge.index];
      if (input === '?') { setKnowledge(current => ({ ...current, view: 'help' })); setExperienceOffset(0); return; }
      if (input === 'f') return beginKnowledgeEditor('filters');
      if (input === 'i') return beginKnowledgeEditor('import');
      if (input === 'q') return beginKnowledgeEditor('probe');
      if (input === 'c') return beginKnowledgeEditor('access');
      if (input === 'm') return void probeCurrentMission();
      if (input === 'o') { setKnowledge(current => ({ ...current, view: 'audit' })); setExperienceOffset(0); return; }
      if (input === 'r') {
        if (knowledge.view === 'detail') return void openKnowledge(knowledge.detail.id);
        if (knowledge.view === 'import' && knowledge.import?.file) return void knowledgeOperation(() => previewKnowledgeFile(knowledge.import.file.path));
        if (knowledge.view === 'probe' && knowledge.probeFile) return void knowledgeOperation(async () => {
          const file = await services.readKnowledgeMaterialFile(knowledge.probeFile.path, { maximumBytes: 64_000 });
          const probe = await services.probeProjectKnowledge(knowledgeProjectId(), file.value);
          setKnowledge(current => ({ ...current, probe, probeFile: file }));
        });
        if (knowledge.view === 'probe' && knowledge.probeMissionId) return void probeCurrentMission();
        return void knowledgeOperation(() => refreshKnowledgeList());
      }
      if (knowledge.view === 'list') {
        if (key.return && record) return void openKnowledge(record.id);
        const step = key.downArrow ? 1 : key.upArrow ? -1 : 0;
        if (step) {
          const index = Math.max(0, Math.min(records.length - 1, knowledge.index + step));
          setKnowledge(current => ({ ...current, index }));
          const nextKnowledge = { ...knowledge, index };
          const frame = knowledgeFrame(experienceResult, nextKnowledge, viewport);
          const selectedLine = frame.lines.findIndex(line => line.startsWith('› '));
          setExperienceOffset(Math.max(0, selectedLine - frame.capacity + 2)); return;
        }
      } else if (knowledge.view === 'detail') {
        if (input === '[' && knowledge.detail.version > 1) return void openKnowledge(knowledge.detail.id, knowledge.detail.version - 1);
        if (input === ']' && knowledge.detail.version < knowledge.headVersion) return void openKnowledge(knowledge.detail.id, knowledge.detail.version + 1);
        if (input === 'e') return beginKnowledgeEditor('revise');
        if (input === 'a') return beginKnowledgeEditor('annotation');
        if (input === 'x') return void mutateKnowledge({ status: knowledge.detail.status === 'active' ? 'archived' : 'active' });
        if (input === 's') return void mutateKnowledge({ visibility: knowledge.detail.visibility === 'shared' ? 'project' : 'shared' });
      } else if (knowledge.view === 'import' && input === 'a') return void applyKnowledgePreview();
      const { capacity, lines } = knowledgeFrame(experienceResult, knowledge, viewport);
      const lastOffset = Math.max(0, lines.length - capacity);
      const step = key.downArrow ? 1 : key.upArrow ? -1 : key.pageDown ? capacity : key.pageUp ? -capacity : 0;
      if (step) setExperienceOffset(current => Math.max(0, Math.min(lastOffset, current + step)));
      return;
    }
    if (mode === 'note') {
      if (busy) return;
      if (key.return) return void submitNote();
      if (key.backspace || key.delete) return setNoteDraft((current) => current.slice(0, -1));
      if (input && !key.ctrl && !key.meta) setNoteDraft((current) => `${current}${input}`);
      return;
    }
    if (mode === 'continue-goal') {
      if (busy) return;
      if (key.return) return void submitGoalContinuation();
      setGoalContinuation(current => {
        const goal = agentConnectionInput(current.goal, input, key, 4000);
        return goal === current.goal ? current : { ...current, goal,
          // An unchanged retry keeps its identity. Correcting a rejected goal
          // is a new request, rather than changing an existing journal body.
          requestId: operationError ? randomUUID() : current.requestId };
      });
      return;
    }
    if (mode !== 'dashboard' || workspaceChanged) return;
    const viewModel = deriveTuiViewModel(snapshot);
    const command = resolveDashboardCommand({ input, key, viewModel, busy });
    if (command === 'quit') exit();
    if (command === 'publish') showMissionForm();
    if (command === 'missions') showMissionList();
    if (command === 'doctor') void showDoctor();
    if (command === 'details') showDetails();
    if (command === 'continueGoal') {
      const mission = snapshot.mission;
      setGoalContinuation({ missionId: mission.id, requestId: randomUUID(), goal: mission.goal || '', oldGoal: mission.goal || '',
        expectedSemanticDigest: mission.semanticSnapshot.digest, manifestDigest: viewModel.continuationManifestDigest,
        missionBudgetMs: mission.missionBudgetMs ?? snapshot.state.missionBudgetMs });
      setMessage(''); setMode('continue-goal');
    }
    if (command === 'viewReference') { setDetailReturnMode('dashboard'); setDetailOffset(0); setMode('reference-details'); }
    if (command === 'prepareReference') void perform('按语义准备参考', services.prepareMissionReference);
    if (command === 'revalidateReference') void perform('复核已有参考', services.revalidateMissionReference);
    if (command === 'experiences') void showExperiences();
    if (command === 'history') void showHistory();
    if (command === 'feedback') setMode('note');
    if (command === 'stop') void perform('停止任务 (Stop mission)', services.stopMission);
    if (command === 'export') void perform('导出任务与待测候选', async () => ({ path: await services.exportMission() }));
    if (command === 'exportBest') void perform('导出已验收最佳源码与证据', async () => ({ path: await services.exportBestCandidate() }));
    if (command === 'resume') void perform('恢复任务 (Resume mission)', services.resumeMission);
    if (command === 'submitTest') void perform('提交冻结候选测试 (Submit frozen test)', services.submitPendingCandidate);
    if (command === 'settleTest') void perform('核对并接收测试结果', services.settlePendingCandidate);
    if (command === 'continueGeneration') void perform('根据测试反馈生成下一候选', services.continuePendingCandidate);
    if (command === 'newAttempt') void (async () => {
      const result = await perform('基于冻结候选另建任务（保存后可按空格启动）', services.newPendingAttempt);
      if (result?.missionId && result.state?.activeMissionId === result.missionId) {
        setSelectedMissionId(result.missionId);
        setOpenedMissionId(result.missionId);
        setMode('dashboard');
      }
    })();
    if (command === 'pause') void perform('暂停任务 (Pause mission)', services.pauseMission);
  });

  if (mode === 'execution-settings') return React.createElement(ExecutionSettings, { state: executionSettings, busy, viewport });
  if (mode === 'agent-connections') return React.createElement(AgentConnections, { state: agentConnections, busy, viewport });
  if (mode === 'agent-settings') return React.createElement(AgentSettings, { ...agentSettings, busy, viewport });
  if (mode === 'home' || mode === 'missions' || workspaceChanged && mode === 'dashboard') return React.createElement(MissionEntry, {
    screen: mode === 'home' ? 'home' : 'missions', snapshot, choice: entryChoice, selectedId: selectedMissionId, loaded,
    message: message || (loaded && snapshot.state?.activeProjectId ? `[K] 知识库 · 当前项目 ${snapshot.state.activeProjectId}` : ''), busy, viewport,
    agentSettingsLabel: typeof services.loadAgentConnections === 'function' ? '模型与服务' : 'Agent设置',
  });
  if (mode === 'publish') return React.createElement(CreateMissionForm, { draft, fieldIndex, editor: formEditor, presentation: formPresentation, message, busy, issue: formIssue, viewport });
  if (mode === 'sources') return React.createElement(MissionSourcePicker, { ...sourceBrowser, baselineOptions: missionFieldOptions(draft, 'baselineFile'), busy, message, viewport });
  if (mode === 'history') return React.createElement(MissionHistory, { document: historyDocument, section: historySection, offset: historyOffset, viewport, message, busy });
  if (mode === 'continue-goal') return React.createElement(ContinueMissionForm, { context: goalContinuation, message, busy, viewport });
  if (mode === 'experiences') {
    const { lines, capacity, hints } = knowledgeFrame(experienceResult, knowledge, viewport);
    const offset = Math.min(experienceOffset, Math.max(0, lines.length - capacity));
    return React.createElement(Box, { flexDirection: 'column', borderStyle: 'round', paddingX: 1, height: Math.max(1, (viewport.rows || 30) - 2), overflow: 'hidden' },
      React.createElement(Text, { color: 'cyan', bold: true, wrap: 'truncate-end' }, `统一知识库 (Project Experiences) · ${knowledge.editor ? '编辑' : knowledge.view}`),
      React.createElement(Text, { wrap: 'truncate-end' }, `${experienceResult?.projectId || '--'} · revision ${experienceResult?.repositoryRevision ?? '--'} · ${offset + 1}–${Math.min(lines.length, offset + capacity)}/${lines.length}`),
      ...lines.slice(offset, offset + capacity).map((line, index) => React.createElement(Text, { key: offset + index, wrap: 'truncate-end' }, line)),
      React.createElement(Text, { color: message ? 'yellow' : undefined, dimColor: !message, wrap: 'truncate-end' }, busy ? '正在处理，请等待回执…' : message || '知识建议与实测证据分别保留；维护不会启动 Agent 或测试。'),
      ...hints.map((hint, index) => React.createElement(Text, { key: `hint-${index}`, inverse: true, wrap: 'truncate-end' }, hint)),
    );
  }
  if (mode === 'note') {
    const width = Math.max(1, (viewport.columns || 80) - 4);
    const height = Math.max(1, (viewport.rows || 30) - 2);
    return React.createElement(Box, { flexDirection: 'column', borderStyle: 'round', paddingX: 1, height, overflow: 'hidden' },
      React.createElement(Text, { color: 'cyan', bold: true, wrap: 'truncate-end' }, '人工反馈 (Human Feedback)'),
      React.createElement(Text, { wrap: 'truncate-end' }, `任务 (Mission): ${snapshot.mission?.id || '--'}`),
      React.createElement(Text, { wrap: 'truncate-end' }, clipDisplayStart(`内容 (Note): ${noteDraft}`, width)),
      React.createElement(Box, { flexGrow: 1 }),
      busy ? React.createElement(Text, { wrap: 'truncate-end' }, '正在提交 (Submitting...)')
        : React.createElement(KeyBar, { width, items: [{ key: 'Enter', label: '提交' }, { key: 'Esc', label: '取消' }] }),
    );
  }
  if (mode === 'doctor' || mode === 'details' || mode === 'reference-details' || mode === 'export-details') return React.createElement(OperationDetails, {
    title: mode === 'export-details' ? '导出位置' : mode === 'reference-details' ? '查看参考与假设' : mode === 'doctor' ? '环境诊断 (Environment Doctor)' : '状态与错误说明', lines: detailLines, offset: detailOffset, viewport,
  });
  const referenceMessage = referenceOperation?.missionId === snapshot.state?.activeMissionId
    ? referenceOperation.runId === snapshot.state?.baseline?.materializer?.runId
      ? formatOperationResultMessage(referenceOperation.label, { ...snapshot,
        preparingReference: !referenceOperation.revalidatingReference, revalidatingReference: referenceOperation.revalidatingReference })
      : '' : message;
  return React.createElement(Dashboard, { snapshot, message: busy || message.startsWith('运行时刷新 (Runtime refresh):') ? message : referenceMessage, viewport });
};

export const runInteractiveTui = async ({ services = defaultServices, renderApp = render, stdout = process.stdout, signal, existingRuntimePolicy = null } = {}) => {
  await services.ensureProductionRuntime({ existingRuntimePolicy, onExistingRuntime: promptExistingRuntime });
  const screen = createTerminalScreenSession(stdout);
  const restoreScreen = () => screen.leave();
  screen.enter();
  process.once('exit', restoreScreen);
  const frames = createTerminalFrameOutput(stdout);
  let stopScreen;
  try {
    const instance = renderApp(React.createElement(App, { services }), { patchConsole: false, stdout: frames.stdout });
    stopScreen=()=>instance.unmount();
    signal?.addEventListener('abort',stopScreen,{once:true});
    if(signal?.aborted)stopScreen();
    await instance.waitUntilExit();
  } finally {
    if(stopScreen)signal?.removeEventListener('abort',stopScreen);
    process.removeListener('exit', restoreScreen);
    frames.dispose();
    restoreScreen();
    await services.stopProductionRuntime().catch(() => {});
  }
};
