import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { App } from '../tools/local-c500-tester/app.mjs';

const copy = value => structuredClone(value);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const cuda = 'C:/fixture/cuda/python.exe';
const keys = { right: '\u001b[C', down: '\u001b[B', save: '\u0013', clear: '\u0015' };
const mount = async services => {
  let frame = '';
  const output = new Writable({ write(chunk, _encoding, done) {
    const text = stripVTControlCharacters(String(chunk));
    if (text.includes('Acagemm')) frame = text.trimEnd();
    if (/TypeError|ReferenceError/u.test(text)) process.stderr.write(text);
    done();
  } });
  Object.assign(output, { columns: 160, rows: 30, isTTY: false });
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const instance = render(React.createElement(App, { services }), {
    stdout: output, stderr: output, stdin: input, patchConsole: false, exitOnCtrlC: false,
  });
  await wait(90);
  return { frame: () => frame, async press(value) { input.write(keys[value] || value); await wait(70); },
    async close() { instance.unmount(); await wait(10); instance.cleanup(); } };
};

for (const outcome of ['applied', 'pending', 'legacy']) {
  let document = {
    revision: 1, editable: true, restartRequired: false,
    settings: { backendId: 'generate-only', pythonExecutable: '' },
    effective: { backendId: 'generate-only', pythonExecutable: '', hardwareDisabled: false },
    candidates: [{ label: 'CUDA Python', pythonExecutable: cuda }],
    capabilities: { hardwareDisabled: false },
    ...(outcome === 'legacy' ? {} : { hotApplySupported: true, application: { status: 'applied', reason: null } }),
  };
  const mission = { id: 'MIS_HOT_APPLY_UI', title: 'Fixture', executionMode: 'iterate', status: 'ready' };
  const snapshot = { state: { activeMissionId: mission.id, missions: [mission], missionPaused: true }, mission, health: {}, tasks: [] };
  const saves = [];
  let stopped = 0;
  const services = {
    loadTuiState: async () => copy(snapshot),
    loadAgentConnections: async () => ({ editable: true, providers: [], connections: [] }),
    loadExecutionSettings: async () => copy(document),
    saveExecutionSettings: async body => {
      saves.push(copy(body));
      assert.equal(body.expectedRevision, document.revision);
      document = { ...document, settings: copy(body.settings), revision: document.revision + 1,
        restartRequired: outcome !== 'applied',
        ...(outcome === 'applied' ? { effective: { ...document.effective, ...body.settings }, application: { status: 'applied', reason: null } }
          : outcome === 'pending' ? { application: { status: 'pending', reason: 'NVIDIA 后端仍有任务未释放' } } : {}),
      };
      return copy(document);
    },
    stopProductionRuntime: async () => { stopped++; },
  };
  const ui = await mount(services);
  try {
    await ui.press('s'); await ui.press('E');
    assert.match(ui.frame(), outcome === 'legacy' ? /保存配置.*重开后生效/u : /保存并应用.*Enter \/ Ctrl\+S/u);
    await ui.press('right'); await ui.press('down'); await ui.press('right');
    assert.match(ui.frame(), /C:\/fixture\/cuda\/python.exe/u);
    await ui.press('save');
    assert.equal(saves.length, 1);
    assert.deepEqual(saves[0].settings, { backendId: 'local-shared-gpu', pythonExecutable: cuda });
    if (outcome === 'applied') {
      assert.match(ui.frame(), /已保存并生效，无需重开。/u);
      assert.match(ui.frame(), /当前：本机 NVIDIA GPU · C:\/fixture\/cuda\/python.exe/u);
      assert.doesNotMatch(ui.frame(), /退出后重开|重开后生效/u);
    } else if (outcome === 'pending') {
      assert.match(ui.frame(), /已保存，目标后端占用：NVIDIA 后端仍有任务未释放；空闲后再次保存即可应用。/u);
      assert.match(ui.frame(), /当前：仅生成候选 · 无需 Python/u);
      assert.match(ui.frame(), /执行方式\s+本机 NVIDIA GPU/u);
      assert.match(ui.frame(), /Python\s+C:\/fixture\/cuda\/python.exe/u);
      assert.doesNotMatch(ui.frame(), /已保存并生效|退出后重开|重开后生效/u);
      await ui.press('clear'); await ui.press('C:/fixture/edited/python.exe');
      assert.match(ui.frame(), /Python\s+C:\/fixture\/edited\/python.exe/u, 'pending settings remain editable');
      assert.equal(saves.length, 1, 'editing a pending selection never resubmits it automatically');
    } else {
      assert.match(ui.frame(), /已保存；退出后重开生效。已有任务保持原执行模式。/u);
      assert.match(ui.frame(), /当前：仅生成候选 · 无需 Python/u);
      assert.doesNotMatch(ui.frame(), /保存并应用|已保存并生效/u);
    }
    assert.equal(stopped, 0, 'saving never restarts the Runtime from the TUI');
  } finally { await ui.close(); }
}

console.log('[execution-hot-apply-tui] applied, target-busy pending with retained edits, and legacy restart wording passed; injected CPU services only');
