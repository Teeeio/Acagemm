// UI/controller integration: actual Ink input streams, injected HTTP client
// methods. No Runtime, model, Python, hardware probe or persisted-state writes.
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { createMissionDraft, deriveMissionForm, editMissionForm, missionDraftIssue, missionFieldRow, missionFieldOptions, missionFieldStatus, missionFormFields, validateMissionDraft } from '../tools/local-c500-tester/mission-form.mjs';
import { deriveMissionConfiguration, editMissionConfiguration, missionConfigurationFields, missionConfigurationIssue } from '../tools/local-c500-tester/mission-configuration.mjs';
import { CreateMissionForm } from '../tools/local-c500-tester/components/CreateMissionForm.mjs';
import { MissionEntry, missionEntryRows } from '../tools/local-c500-tester/components/MissionEntry.mjs';
import { MissionSourcePicker, inheritedSourceSelection } from '../tools/local-c500-tester/components/MissionSourcePicker.mjs';
import { App } from '../tools/local-c500-tester/app.mjs';
import { main } from '../tools/local-c500-tester/tui.mjs';
import { assertMissionHistory, missionHistoryLines } from '../tools/local-c500-tester/mission-history.mjs';
import { buildIterationEvaluation, renderIterationEvaluationMarkdown } from '../client-runtime/iteration-evaluation.mjs';
import { traceRecord } from '../client-runtime/iteration-trace.mjs';
import { missionSpecificationFromForm, normalizeGenericMissionSpecification } from '../tools/local-c500-tester/mission-spec.mjs';
import { describeMissionGoal } from '../client-runtime/mission-objective.mjs';
import { deriveTuiViewModel, projectExperienceLines, renderDashboardSnapshot, renderPublishSnapshot, resolveDashboardCommand, roundExperienceLines } from '../tools/local-c500-tester/tui-state.mjs';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (predicate, label) => {
  const end = Date.now() + 2500;
  while (!predicate() && Date.now() < end) await delay(10);
  assert.ok(predicate(), label);
};
const mount = async (element, { rows = 30, columns = 110 } = {}) => {
  const stdout = new PassThrough();
  Object.assign(stdout, { rows, columns, isTTY: true });
  const stdin = new PassThrough();
  Object.assign(stdin, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const writes = [];
  stdout.on('data', (chunk) => writes.push(chunk.toString()));
  const instance = render(element, { stdout, stderr: stdout, stdin, exitOnCtrlC: false, patchConsole: false });
  await delay(60);
  return {
    writes, stdout,
    text: () => stripVTControlCharacters(writes.join('')),
    frame: () => stripVTControlCharacters([...writes].reverse().find(write => write.includes('Acagemm')) || ''),
    send: async (input) => { stdin.write(input); await delay(50); },
    close: async () => { const exited = instance.waitUntilExit(); instance.unmount(); await exited; instance.cleanup(); stdin.destroy(); stdout.destroy(); },
  };
};
const reviewedPreview = (selections, files) => ({ selections, files, totalBytes: files.reduce((sum, file) => sum + file.size, 0),
  excludedFiles: [], generatedFiles: [], sourcePolicy: { digest: 'fixture-policy', includeIgnoredPaths: [] }, reviewDigest: JSON.stringify({ selections, files }) });
let checks = 0;
const check = (label) => { checks++; console.log(`[generic-tui-form] ${label}`); };

const managedDraft = createMissionDraft({ recommendedTests: false }); // Explicit old blank-field editing fixture.
assert.equal(managedDraft.sourceMode, 'managed');
assert.equal(missionFormFields(managedDraft).includes('repository'), false);
assert.equal(missionFormFields(managedDraft).includes('dependencyFiles'), false);
assert.equal(missionFieldStatus(managedDraft, 'sourceFiles').state, 'optional');
assert.equal(editMissionForm({ draft: managedDraft, fieldIndex: missionFormFields(managedDraft).indexOf('sourceFiles'), key: { return: true } }).browseSources, true);
// Legacy programmatic repository forms remain compatible; the default UI is managed.
const draft = { ...managedDraft, sourceMode: 'repository' };
assert.equal(draft.mode, 'generic');
assert.equal(draft.inputMode, 'form');
assert.equal(draft.execution, 'save');
assert.equal(draft.specPath, '');
assert.equal(draft.language, '');
assert.equal(draft.target, '');
assert.equal(missionFormFields(draft).includes('specPath'), false);
const validForm = {
  ...draft, repository: 'F:/源码/dirty-repository', operator: 'affine', goal: 'preserve affine semantics',
  language: 'pytorch-python', target: 'ascend-npu', baselineFile: 'reference.py', dependencyFiles: 'deps/helper.py',
  semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous',
  semanticMath: 'y = x + 1', semanticConstraints: 'preserve dtype', semanticBoundaries: 'N=0 returns empty',
  seed: '0', requestedCases: '24', requiredCategories: 'minimal,boundary', atol: '1e-3', rtol: '0',
  requiredProfiles: 'primary,boundary', primaryProfile: 'primary', warmup: '50', repeats: '200', settleTolerance: '0.02', maxSettlements: '8',
};
assert.notEqual(draft, createMissionDraft());
assert.match(renderPublishSnapshot(managedDraft), /通用任务 \(generic\)/);
assert.match(renderPublishSnapshot(managedDraft), /\[Enter\] 保存任务/);
assert.match(renderPublishSnapshot(managedDraft), /Cloud not deployed/);
assert.doesNotMatch(renderPublishSnapshot(managedDraft), /C550|Run local|Publish and start/);
check('neutral generic defaults, explicit cloud unavailability and save action');

let editing = { draft, fieldIndex: missionFormFields(draft).indexOf('repository') };
editing = editMissionForm({ ...editing, input: 'F:/算子/repository' });
assert.equal(editing.draft.repository, 'F:/算子/repository');
assert.equal(draft.repository, '', 'input does not mutate an earlier draft');
assert.equal(validateMissionDraft(validForm), null);
assert.match(validateMissionDraft({ ...validForm, repository: 'relative-repo' }), /absolute path/);
assert.equal(validateMissionDraft({ ...validForm, repository: '\\\\server\\share\\repo' }), null);
for (const timeBudget of ['-1', '0', '2.5', '9007199254740992']) assert.match(validateMissionDraft({ ...validForm, timeBudget }), /正整数/);
assert.equal(validateMissionDraft({ ...validForm, timeBudget: '60000' }), null);
assert.match(validateMissionDraft({ ...validForm, execution: 'cloud' }), /请选择/);
assert.equal(validateMissionDraft({ ...draft, inputMode: 'spec-file', specPath: 'F:/task.json' }), null);
assert.match(validateMissionDraft({ ...draft, inputMode: 'spec-file', specPath: 'relative.json' }), /absolute path/);
check('portable absolute paths, optional repository override and bounded budget validation');
for (const rows of [12, 30]) {
  const architectureDraft = { ...validForm, target: 'nvidia-gpu', targetArchitecture: 'sm86' };
  const architectureForm = await mount(React.createElement(CreateMissionForm, { draft: architectureDraft,
    presentation: { advancedGroups: ['materials'] }, fieldIndex: missionConfigurationFields(architectureDraft, null, { advancedGroups: ['materials'] }).indexOf('targetArchitecture'), viewport: { rows, columns: 80 } }), { rows, columns: 80 });
  try {
    assert.match(architectureForm.text(), /目标架构/);
    assert.match(architectureForm.text(), /sm86/);
    assert.match(architectureForm.text(), /Esc/);
    const frameLines = architectureForm.frame().split('\n').filter(line => line.trim());
    assert.ok(frameLines.length <= rows, `architecture field fits ${rows} terminal rows`);
  } finally { await architectureForm.close(); }
}
check('target architecture stays visible and usable in actual 80x12 / 80x30 Ink forms');

const indexOf = (key, current = draft) => missionFormFields(current).indexOf(key);
const tensorPart = (current, side, index, part) => deriveMissionForm(current, missionFormFields(current).indexOf(`tensor:${side}:${index}:${part}`), { rows: 400 }).rows.find((row) => row.selected).text;
let target = { draft, fieldIndex: indexOf('target') };
const targets = [];
for (let index = 0; index < 6; index++) {
  target = editMissionForm({ ...target, key: { rightArrow: true } });
  targets.push(target.draft.target);
  assert.equal(target.draft.language, '');
  assert.equal(target.draft.mode, 'generic');
}
assert.deepEqual(targets, ['nvidia-gpu', 'C500', 'Ascend910B', 'C550', 'ascend-npu', '']);
let language = { draft, fieldIndex: indexOf('language') };
const languages = [];
for (let index = 0; index < 6; index++) {
  language = editMissionForm({ ...language, key: { rightArrow: true } });
  languages.push(language.draft.language);
}
assert.deepEqual(languages, ['pytorch-python', 'cuda-cpp-extension', 'triton', 'mxmaca-cpp-extension', 'ascend-cpp-extension', '']);
const example = { draft: { ...draft, mode: 'fixed-example' }, fieldIndex: 0 }; // Retained legacy draft, absent from new product navigation.
assert.equal(example.draft.mode, 'fixed-example');
assert.deepEqual(missionFormFields(example.draft), ['mode', 'profileId', 'webResearchEnabled', 'requireAuthority', 'timeBudget']);
assert.equal(editMissionForm({ ...example, fieldIndex: 1, input: ' ' }).draft.profileId, 'flash-mla-decode-triton-v01');
assert.match(renderPublishSnapshot(example.draft), /冻结的语义和测试矩阵/);
assert.equal(editMissionForm({ draft, fieldIndex: 0, key: { tab: true, shift: true } }).fieldIndex, missionFormFields(draft).length - 1);
assert.equal(editMissionForm({ draft: { ...draft, goal: 'a🧪' }, fieldIndex: indexOf('goal'), key: { backspace: true } }).draft.goal, 'a');
assert.equal(editMissionForm({ draft: { ...draft, goal: 'text' }, fieldIndex: indexOf('goal'), input: 'u', key: { ctrl: true } }).draft.goal, '');
check('independent target/language choices, retained legacy fixed examples and keyboard editing');

// Per-field feedback mirrors submission rules; helpers never fill values.
assert.equal(missionFieldStatus(draft, 'repository').state, 'empty');
assert.equal(missionFieldStatus(draft, 'dependencyFiles').state, 'optional');
assert.equal(missionFieldStatus(validForm, 'repository').state, 'ok');
assert.match(missionFieldStatus({ ...validForm, repository: 'relative' }, 'repository').problem, /绝对路径/);
assert.match(missionFieldStatus({ ...validForm, primaryProfile: 'other' }, 'primaryProfile').problem, /primary, boundary/);
assert.equal(missionFieldStatus({ ...validForm, semanticInputs: 'x:float32[N]@contiguous; x:float32[N]@contiguous' }, 'semanticInputs').state, 'error');
for (const field of missionFormFields(validForm)) assert.ok(['ok', 'optional'].includes(missionFieldStatus(validForm, field).state), field);
assert.equal(missionDraftIssue(validForm), null);
assert.equal(missionDraftIssue(draft).fieldIndex, indexOf('repository'));
assert.equal(missionDraftIssue({ ...validForm, atol: '-1' }).fieldIndex, indexOf('atol', validForm));
assert.deepEqual(missionFieldOptions(validForm, 'primaryProfile').map((option) => option.value), ['primary', 'boundary']);
assert.equal(missionFieldOptions(draft, 'language').some((option) => option.value === ''), false, 'no blank option is offered');
const primary = { draft: { ...validForm, primaryProfile: '' }, fieldIndex: indexOf('primaryProfile', validForm) };
assert.equal(editMissionForm({ ...primary, key: { rightArrow: true } }).draft.primaryProfile, 'primary');
assert.equal(editMissionForm({ ...primary, key: { leftArrow: true } }).draft.primaryProfile, 'boundary');
assert.equal(editMissionForm({ draft, fieldIndex: indexOf('primaryProfile'), key: { rightArrow: true } }).draft.primaryProfile, '', 'no profiles listed -> nothing picked');
assert.equal(editMissionForm({ draft, fieldIndex: indexOf('requiredProfiles'), input: 'a，b' }).draft.requiredProfiles, 'a,b');
assert.equal(editMissionForm({ draft, fieldIndex: indexOf('atol'), input: '１ｅ－３' }).draft.atol, '1e-3');
assert.equal(editMissionForm({ draft, fieldIndex: indexOf('goal'), input: '保持语义，降低延迟' }).draft.goal, '保持语义，降低延迟', 'prose is not normalized');
const formView = deriveMissionForm(draft, indexOf('repository'), { rows: 30 });
assert.equal(formView.ready, false);
assert.equal(formView.groups.length, 4);
assert.ok(formView.blocking > 0);
assert.equal(deriveMissionForm(validForm, 0, { rows: 30 }).ready, true);
assert.equal(deriveMissionForm(validForm, 0, { rows: 30 }).groups.every((group) => group.done === group.total), true);
check('live per-field status, first-blocking-field focus, profile pick and full-width normalization');

// Operator suggestions: ←→ picks a common name, typing still wins.
const opAt = indexOf('operator');
assert.equal(editMissionForm({ draft, fieldIndex: opAt, key: { rightArrow: true } }).draft.operator, 'matmul');
assert.equal(editMissionForm({ draft: { ...draft, operator: 'matmul' }, fieldIndex: opAt, key: { rightArrow: true } }).draft.operator, 'softmax');
assert.equal(editMissionForm({ draft: { ...draft, operator: 'my_op' }, fieldIndex: opAt, input: '2' }).draft.operator, 'my_op2');
assert.ok(missionFieldOptions({ ...draft, operator: 'softmax' }, 'operator').find((option) => option.selected)?.value === 'softmax');
// Goal templates compose goal text; the Runtime's own parser (the one the Accept
// Gate grades with) must read back exactly the number the user typed.
const goalAt = indexOf('goal');
const typeGoal = (start, keys) => keys.reduce((current, step) => editMissionForm({ draft: current, fieldIndex: goalAt, ...step }).draft, start);
const relative = typeGoal({ ...validForm, goal: 'my own words' }, [{ key: { rightArrow: true } }, { key: { rightArrow: true } }, { input: '２' }, { input: '0' }]);
assert.equal(relative.goalPreset, 'relative');
assert.equal(relative.goalCustom, 'my own words', 'custom text is kept aside');
assert.equal(describeMissionGoal({ goal: relative.goal }).relativeTarget, 0.2);
assert.equal(describeMissionGoal({ goal: relative.goal }).absoluteThreshold, null);
assert.equal(validateMissionDraft(relative), null);
assert.equal(missionSpecificationFromForm(relative).goal, relative.goal, 'submitted goal is the composed text');
const absolute = typeGoal(validForm, [{ key: { leftArrow: true } }, { input: '12.5' }]);
assert.equal(absolute.goalPreset, 'absolute');
assert.equal(describeMissionGoal({ goal: absolute.goal }).absoluteThreshold, 12.5);
const maximize = typeGoal(validForm, [{ key: { rightArrow: true } }]);
assert.deepEqual([describeMissionGoal({ goal: maximize.goal }).absoluteThreshold, describeMissionGoal({ goal: maximize.goal }).relativeTarget], [null, null]);
assert.equal(typeGoal(maximize, [{ input: 'x' }]).goal, maximize.goal, '持续优化 ignores typing');
assert.equal(typeGoal(relative, [{ key: { leftArrow: true } }, { key: { leftArrow: true } }]).goal, 'my own words', 'back to 自定义 restores text');
// A picked numeric template with no or bad number blocks submission, never guesses.
const blankRelative = typeGoal(validForm, [{ key: { rightArrow: true } }, { key: { rightArrow: true } }]);
assert.equal(blankRelative.goal, '');
assert.equal(missionFieldStatus(blankRelative, 'goal').state, 'empty');
assert.ok(validateMissionDraft(blankRelative));
assert.equal(missionDraftIssue(blankRelative).fieldIndex, goalAt);
assert.equal(missionFieldStatus(typeGoal(blankRelative, [{ input: '150' }]), 'goal').state, 'error');
assert.equal(typeGoal(blankRelative, [{ input: '150' }]).goal, '');
assert.equal(typeGoal(blankRelative, [{ input: 'a1b' }]).goalValue, 'a1b', 'invalid goal input is kept visible');
assert.equal(missionFieldStatus(typeGoal(blankRelative, [{ input: 'a1b' }]), 'goal').state, 'error');
const specRelative = { ...blankRelative, inputMode: 'spec-file', specPath: 'F:/work/task.json', language: 'from-spec', target: 'from-spec' };
assert.match(validateMissionDraft(specRelative), /目标/u, 'spec-file mode does not silently inherit a half-filled template');
// The note under the goal is the Runtime's reading, including the ms pitfall.
const noteOf = (goal) => deriveMissionForm({ ...validForm, goal }, goalAt, { rows: 30 }).rows.find((row) => row.field === 'goal').note;
assert.match(noteOf(relative.goal).text, /基线 × 0\.8/u);
assert.match(noteOf('延迟低于 50 us').text, /≤ 50 us/u);
assert.match(noteOf('延迟低于 2 ms').text, /2000 us.*换算/u);
assert.equal(describeMissionGoal({ goal: 'latency <= 2 ms' }).absoluteThreshold, 2000);
const absoluteSpec = missionSpecificationFromForm({ ...validForm, goal: '延迟低于 2 ms' });
assert.equal(absoluteSpec.objective.mode, 'threshold');
assert.equal(absoluteSpec.objective.targetLatencyUs, 2000);
assert.equal(missionSpecificationFromForm({ ...validForm, goal: '至少提升 20%' }).objective.targetRelativeImprovement, 0.2);
assert.match(noteOf('降低延迟').text, /未指定数值目标.*主场景严格优于基线.*保护所选场景/u);
check('operator suggestions and goal templates read back through the Runtime goal parser');

// Test and semantic presets: ←→ writes a value the unchanged submission rule
// accepts; nothing is pre-filled and typing still works.
const pick = (start, field, steps) => Array.from({ length: steps }).reduce((current) => editMissionForm({ draft: current, fieldIndex: indexOf(field, current), key: { rightArrow: true } }).draft, start);
const testFields = ['seed', 'requestedCases', 'requiredCategories', 'atol', 'rtol', 'requiredProfiles', 'warmup', 'repeats', 'settleTolerance', 'maxSettlements'];
for (const field of testFields) {
  assert.equal(draft[field], '', `${field} starts blank`);
  assert.equal(missionFieldStatus(draft, field).state, 'empty', `${field} is still required`);
  const options = missionFieldOptions(draft, field);
  assert.ok(options.length >= 3, field);
  for (let step = 1; step <= options.length; step++) {
    const picked = pick(validForm, field, step);
    assert.equal(missionFieldStatus(picked, field).state, 'ok', `${field} preset ${picked[field]}`);
  }
}
assert.equal(pick(draft, 'requestedCases', 1).requestedCases, '8');
assert.equal(pick({ ...draft, requestedCases: '8' }, 'requestedCases', 1).requestedCases, '24');
assert.equal(editMissionForm({ draft, fieldIndex: indexOf('atol'), key: { leftArrow: true } }).draft.atol, '0');
assert.equal(editMissionForm({ draft, fieldIndex: indexOf('requestedCases'), input: '3x2' }).draft.requestedCases, '3x2', 'integer input is never silently rewritten');
assert.equal(editMissionForm({ draft, fieldIndex: indexOf('atol'), input: '2.5e-4a' }).draft.atol, '2.5e-4a');
// Presets never weaken a rule: a typed bad value is still refused.
assert.equal(missionFieldStatus({ ...validForm, settleTolerance: '1' }, 'settleTolerance').state, 'error');
assert.equal(missionFieldStatus({ ...validForm, requestedCases: '0' }, 'requestedCases').state, 'error');
const semanticFields = ['semanticMath', 'semanticConstraints', 'semanticBoundaries'];
const addTemplate = (current, side) => editMissionForm({ draft: current, fieldIndex: indexOf(`tensorTemplate:${side}`, current), key: { return: true } }).draft;
for (const operator of ['matmul', 'softmax', 'layer_norm', 'rms_norm', 'attention', 'gelu', 'affine', 'GEMM', 'my_custom_op']) {
  for (const field of semanticFields) {
    const options = missionFieldOptions({ ...validForm, operator }, field) || [];
    for (let step = 1; step <= options.length; step++) {
      const picked = pick({ ...validForm, operator, [field]: '' }, field, step);
      assert.equal(missionFieldStatus(picked, field).state, 'ok', `${operator} ${field} preset ${picked[field]}`);
    }
  }
}
assert.equal(missionFieldOptions({ ...draft, operator: 'my_custom_op' }, 'semanticMath'), null, 'no formula is guessed for an unknown operator');
let templated = semanticFields.reduce((current, field) => pick(current, field, 1),
  testFields.reduce((current, field) => pick(current, field, 1), { ...validForm, ...Object.fromEntries([...testFields, ...semanticFields].map((field) => [field, ''])), operator: 'matmul', primaryProfile: 'primary' }));
templated = addTemplate(addTemplate({ ...templated, semanticInputs: '', semanticOutputs: '' }, 'inputs'), 'outputs');
assert.equal(templated.semanticInputs, 'a:float32[M,K]@contiguous; b:float32[K,N]@contiguous');
const half = pick(pick({ ...templated, semanticOutputs: '' }, 'tensor:inputs:0:dtype', 1), 'tensor:inputs:1:dtype', 1);
assert.equal(half.semanticInputs, 'a:float16[M,K]@contiguous; b:float16[K,N]@contiguous');
assert.equal(addTemplate(half, 'outputs').semanticOutputs, 'c:float16[M,N]@contiguous', 'output templates follow the input dtype');
const templatedSpec = missionSpecificationFromForm(templated);
assert.deepEqual(templatedSpec.semanticDraft.inputs.map((tensor) => tensor.shape), [['M', 'K'], ['K', 'N']]);
assert.equal(templatedSpec.testMatrix.testSpec.correctness.requestedCases, 8);
assert.deepEqual(templatedSpec.testMatrix.testSpec.correctness.requiredCategories, ['minimal', 'boundary']);
assert.match(deriveMissionForm(templated, indexOf('semanticMath', templated), { rows: 30 }).rows.find((row) => row.selected).note.text, /独立基线/u);
check('test presets and operator semantic templates pass the unchanged submission rules');
// Measurement tier: an explicit pick that writes and freezes concrete numbers;
// 自定义 (or nothing picked) shows the four values for editing.
assert.equal(missionFieldStatus(draft, 'measurementTier').state, 'optional', 'the four values carry the requirement');
const tierKey = (current, key) => editMissionForm({ draft: current, fieldIndex: indexOf('measurementTier', current), key });
const quick = tierKey(draft, { rightArrow: true }).draft;
assert.deepEqual([quick.measurementTier, quick.warmup, quick.repeats, quick.settleTolerance, quick.maxSettlements], ['quick', '10', '100', '0.05', '4']);
assert.ok(!missionFormFields(quick).includes('warmup'), 'a picked tier hides the four rows and shows a summary');
assert.match(deriveMissionForm(quick, indexOf('measurementTier', quick), { rows: 30 }).rows.find((row) => row.selected).note.text, /快速：预热 10 · 测量 100/u);
const strict = tierKey(tierKey(quick, { rightArrow: true }).draft, { rightArrow: true }).draft;
assert.deepEqual([strict.warmup, strict.repeats, strict.settleTolerance, strict.maxSettlements], ['100', '500', '0.01', '16']);
const custom = tierKey(strict, { rightArrow: true }).draft;
assert.equal(custom.measurementTier, 'custom');
assert.equal(custom.repeats, '500', '自定义 keeps the current numbers editable');
assert.ok(missionFormFields(custom).includes('repeats'));
const tieredSpec = missionSpecificationFromForm({ ...validForm, ...tierKey(validForm, { leftArrow: true }).draft });
assert.equal(tieredSpec.testMatrix.testSpec.benchmark.repeats, 200, 'the tier values are what is frozen');
assert.equal('measurementTier' in tieredSpec.testMatrix.testSpec.benchmark, false, 'the tier name is a form aid, not a spec field');
// Categories: digit keys toggle the four known categories; typed ones still work.
const toggled = [1, 3, 4].reduce((current, digit) => editMissionForm({ draft: current, fieldIndex: indexOf('requiredCategories'), input: String(digit) }).draft, draft);
assert.equal(toggled.requiredCategories, 'minimal,boundary,ragged');
assert.equal(editMissionForm({ draft: toggled, fieldIndex: indexOf('requiredCategories'), input: '3' }).draft.requiredCategories, 'minimal,ragged', 'a second press removes it');
assert.equal(editMissionForm({ draft: { ...draft, requiredCategories: 'fp8_' }, fieldIndex: indexOf('requiredCategories'), input: '1' }).draft.requiredCategories, 'fp8_1', 'digits type normally inside a custom category');
assert.match(deriveMissionForm({ ...validForm, requiredCategories: toggled.requiredCategories }, indexOf('requiredCategories', validForm), { rows: 30 }).rows.find((row) => row.selected).note.text, /boundary 边界值/u);
assert.match(missionFieldStatus({ ...validForm, requestedCases: '2', requiredCategories: 'minimal,boundary,ragged' }, 'requiredCategories').problem, /至少要 3/u, 'each category needs a case');
// Per-dtype tolerance: one optional row per declared dtype, frozen into the spec.
const mixed = { ...validForm, semanticInputs: 'x:float16[N]@contiguous; s:float32[]@scalar', semanticOutputs: 'y:float16[N]@contiguous' };
assert.deepEqual(missionFormFields(mixed).filter((field) => field.startsWith('tol:')), ['tol:float16']);
assert.equal(missionFieldStatus(mixed, 'tol:float16').state, 'optional');
const tolAt = missionFormFields(mixed).indexOf('tol:float16');
const picked16 = editMissionForm({ draft: mixed, fieldIndex: tolAt, key: { rightArrow: true } }).draft;
assert.equal(picked16.dtypeTolerance.float16, '1e-3');
const typed16 = editMissionForm({ draft: { ...mixed, dtypeTolerance: { float16: '1e-3' } }, fieldIndex: tolAt, input: '/2e-4' }).draft;
assert.equal(typed16.dtypeTolerance.float16, '1e-3/2e-4');
const mixedSpec = missionSpecificationFromForm(typed16).testMatrix.testSpec.correctness;
assert.equal(mixedSpec.toleranceScope, 'output-dtype');
assert.equal(mixedSpec.requireCosDiffBelow, 1e-5);
assert.equal(mixedSpec.tensors.inputs[0].layout, 'contiguous');
assert.equal(mixedSpec.tensors.inputs[1].layout, 'scalar');
assert.throws(() => missionSpecificationFromForm({ ...typed16, semanticOutputs: 'y:float16[N]@channels_last' }), /四维/u);
assert.equal(missionFieldStatus({ ...typed16, cosineTolerance: '0' }, 'cosineTolerance').state, 'error');
assert.deepEqual(mixedSpec.dtypeTolerance, { float16: { atol: 1e-3, rtol: 2e-4 } }, 'only typed dtypes are frozen');
assert.deepEqual(mixedSpec.tensors.inputs.map((tensor) => [tensor.name, tensor.dtype, tensor.shape]), [['x', 'float16', ['N']], ['s', 'float32', []]], 'the declared tensors are frozen for the runner');
assert.equal(missionFieldStatus({ ...mixed, dtypeTolerance: { float16: '-1' } }, 'tol:float16').state, 'error');
assert.notEqual(validateMissionDraft({ ...mixed, dtypeTolerance: { float16: '1/2/3' } }), null, 'a malformed tolerance blocks submission');
assert.equal(missionSpecificationFromForm({ ...mixed, dtypeTolerance: { bfloat16: '1e-2' } }).testMatrix.testSpec.correctness.dtypeTolerance, undefined, 'undeclared dtypes are dropped');
check('measurement tiers freeze concrete numbers, categories toggle, and per-dtype tolerance rows follow the tensors');
// Tensor controls are the only editing entry; serialized text is API storage.
const on = (current, field, key = {}, input = '') => editMissionForm({ draft: current, fieldIndex: missionFormFields(current).indexOf(field), key, input });
const blankSemantics = { ...validForm, semanticInputs: '', semanticOutputs: '', semanticConstraints: '', semanticBoundaries: '', dtypeTolerance: {} };
assert.deepEqual(missionFormFields(blankSemantics).filter((field) => field.startsWith('tensor')), ['tensorTemplate:inputs', 'tensorAdd:inputs', 'tensorTemplate:outputs', 'tensorAdd:outputs']);
assert.ok(!missionFormFields(blankSemantics).some((field) => ['semanticInputs', 'semanticOutputs'].includes(field)));
const addedIn = on(blankSemantics, 'tensorAdd:inputs', { return: true });
assert.equal(addedIn.submit, false, 'Enter on an add row adds, it does not submit');
assert.equal(missionFormFields(addedIn.draft)[addedIn.fieldIndex], 'tensor:inputs:0:dtype', 'focus lands on the dtype pick');
assert.equal(tensorPart(addedIn.draft, 'inputs', 0, 'name'), 'x', 'a suggested name, editable');
assert.equal(missionFieldStatus(addedIn.draft, 'tensor:inputs:0:dtype').state, 'empty', 'dtype is never guessed');
let built = on(addedIn.draft, 'tensor:inputs:0:dtype', { rightArrow: true }).draft;
built = on(built, 'tensor:inputs:0:dtype', { rightArrow: true }).draft;
built = on(built, 'tensor:inputs:0:shape', { rightArrow: true }).draft;
built = on(built, 'tensor:inputs:0:dim:0', {}, 'M').draft;
built = on(built, 'tensor:inputs:0:dim:1', {}, 'K').draft;
built = on(built, 'tensor:inputs:0:layout', { rightArrow: true }).draft;
assert.equal(built.semanticInputs, 'x:float16[M,K]@contiguous');
built = on(on(built, 'tensor:inputs:0:name', { ctrl: true }, 'u').draft, 'tensor:inputs:0:name', {}, 'a b!').draft;
assert.equal(built.semanticInputs, 'a b!:float16[M,K]@contiguous', 'invalid name text stays visible instead of becoming a different name');
assert.equal(missionFieldStatus(built, 'tensor:inputs:0:name').state, 'error');
built = on(on(built, 'tensor:inputs:0:name', { ctrl: true }, 'u').draft, 'tensor:inputs:0:name', {}, 'ab').draft;
built = on(built, 'tensorAdd:outputs', { return: true }).draft;
built = on(on(on(built, 'tensor:outputs:0:dtype', { rightArrow: true }).draft, 'tensor:outputs:0:dim:0', {}, 'M').draft, 'tensor:outputs:0:layout', { rightArrow: true }).draft;
assert.equal(built.semanticOutputs, 'y:float32[M]@contiguous');
assert.deepEqual(missionFormFields(built).filter((field) => field.startsWith('tol:')), ['tol:float32'], 'tolerance rows follow only the output dtypes');
assert.equal(missionFieldStatus(built, 'semanticInputs').state, 'ok');
const dup = on(built, 'tensorAdd:inputs', { return: true }).draft;
assert.equal(tensorPart(dup, 'inputs', 1, 'name'), 'x', 'suggested names skip used ones');
assert.equal(missionFieldStatus({ ...built, semanticInputs: 'ab:float16[M,K]@contiguous; ab:float16[M]@contiguous' }, 'tensor:inputs:1:name').state, 'error');
assert.equal(missionFieldStatus({ ...built, semanticInputs: 'ab:float16[M,K!]@contiguous' }, 'tensor:inputs:0:dim:1').state, 'error');
const dropped = on(dup, 'tensor:inputs:1:delete', { return: true });
assert.equal(dropped.submit, false, 'deletion is an edit, not submission');
assert.equal(dropped.draft.semanticInputs, built.semanticInputs, 'visible delete removes only this tensor');
assert.equal(missionFormFields(dropped.draft)[dropped.fieldIndex], 'tensorAdd:inputs');
assert.equal(on(dup, 'tensor:inputs:1:name', { ctrl: true }, 'd').draft.semanticInputs, built.semanticInputs, 'Ctrl+D remains compatible');
const noInputs = on(built, 'tensor:inputs:0:delete', { return: true }).draft;
assert.equal(missionFieldStatus(noInputs, 'tensorAdd:inputs').state, 'empty', 'last deletion leaves an actionable required add row');
assert.equal(noInputs.semanticOutputs, built.semanticOutputs);
const matmulSet = addTemplate({ ...blankSemantics, operator: 'matmul' }, 'inputs');
assert.deepEqual(missionFormFields(matmulSet).filter((field) => /^tensor:inputs:\d+:name$/u.test(field)).map((field) => tensorPart(matmulSet, 'inputs', Number(field.split(':')[2]), 'name')), ['a', 'b']);
assert.equal(missionFieldStatus({ ...blankSemantics, semanticInputs: 'x:float32[N' }, 'semanticInputs').state, 'error');
const malformed = { ...built, semanticInputs: 'broken:[a]b]@c; valid:float32[N]@contiguous' };
assert.ok(missionFormFields(malformed).includes('tensor:inputs:0:delete'), 'malformed legacy items remain removable');
assert.equal(on(malformed, 'tensor:inputs:1:name', {}, '2').draft.semanticInputs, 'broken:[a]b]@c; valid2:float32[N]@contiguous');
assert.equal(on(malformed, 'tensor:inputs:0:delete', { return: true }).draft.semanticInputs, 'valid:float32[N]@contiguous');
assert.equal(on(built, 'tensor:inputs:0:dim:0', {}, ',K').draft, built, 'a dimension paste cannot add another axis through syntax');
assert.match(on(built, 'tensor:inputs:0:dim:0', {}, ',K').issue, /逐维/u);
const layoutValues = (current) => missionFieldOptions(current, 'tensor:inputs:0:layout').map((option) => option.value);
assert.deepEqual(layoutValues(built), ['contiguous', 'strided']);
let rankFour = on(on(built, 'tensor:inputs:0:shape', { rightArrow: true }).draft, 'tensor:inputs:0:shape', { rightArrow: true }).draft;
assert.deepEqual(layoutValues(rankFour), ['contiguous', 'strided', 'channels_last']);
rankFour = on(on(rankFour, 'tensor:inputs:0:layout', { rightArrow: true }).draft, 'tensor:inputs:0:layout', { rightArrow: true }).draft;
assert.match(rankFour.semanticInputs, /@channels_last/u);
const rankThree = on(rankFour, 'tensor:inputs:0:shape', { leftArrow: true }).draft;
assert.ok(rankThree.semanticInputs.endsWith('@'), 'rank change clears an incompatible layout, never silently weakens it');
assert.equal(missionFieldStatus(rankThree, 'tensor:inputs:0:layout').state, 'empty');
const scalar = on(on(built, 'tensor:inputs:0:shape', { leftArrow: true }).draft, 'tensor:inputs:0:shape', { leftArrow: true }).draft;
assert.equal(scalar.semanticInputs, 'ab:float16[]@scalar');
assert.deepEqual(layoutValues(scalar), ['scalar']);
assert.ok(!missionFormFields(scalar).includes('tensor:inputs:0:dim:0'));
const oldScalarLayout = { ...validForm, semanticInputs: 'x:float32[]@contiguous' };
assert.equal(missionDraftIssue(oldScalarLayout).fieldIndex, indexOf('tensor:inputs:0:layout', oldScalarLayout), 'visible invalid selection cannot bypass UI submission validation');
const vectorAgain = on(scalar, 'tensor:inputs:0:shape', { rightArrow: true }).draft;
assert.equal(missionFieldStatus(vectorAgain, 'tensor:inputs:0:dim:0').state, 'empty', 'new extent must be filled, not interpreted as scalar');
assert.equal(on(built, 'tensor:inputs:0:dim:0', { return: true }).submit, false, 'Enter confirms a tensor field instead of submitting the Mission');
assert.equal(missionFormFields(built)[on(built, 'tensor:inputs:0:layout', { return: true }).fieldIndex], 'tensorAdd:inputs');
// Constraints: digits toggle common ones, typed text stays as a note.
const ruled = [1, 2].reduce((current, digit) => on(current, 'semanticConstraints', {}, String(digit)).draft, built);
assert.equal(ruled.semanticConstraints, '输出 dtype 与输入一致; 不修改输入', 'the toggles write the template syntax');
assert.equal(on(ruled, 'semanticConstraints', {}, '1').draft.semanticConstraints, '不修改输入');
const noted = on({ ...ruled, semanticConstraints: `${ruled.semanticConstraints}; 仅支持 K%8==0` }, 'semanticConstraints', {}, '4').draft;
assert.equal(noted.semanticConstraints, `${ruled.semanticConstraints}; 仅支持 K%8==04`, 'digits type normally once a note is written');
assert.match(deriveMissionForm(ruled, missionFormFields(ruled).indexOf('semanticConstraints'), { rows: 30 }).rows.find((row) => row.selected).note.text, /已选 输出 dtype 与输入一致、不修改输入/u);
// Boundaries: one row per named dimension, written as `D=0 <behavior>`.
assert.deepEqual(missionFormFields(built).filter((field) => field.startsWith('boundary:')), ['boundary:M', 'boundary:K']);
let bounded = on(built, 'boundary:K', { rightArrow: true }).draft;
bounded = on(on(bounded, 'boundary:M', { rightArrow: true }).draft, 'boundary:K', { rightArrow: true }).draft;
assert.equal(bounded.semanticBoundaries, 'M=0 返回空张量; K=0 输出全 0');
assert.equal(on({ ...bounded, semanticBoundaries: `${bounded.semanticBoundaries}; 其他规则` }, 'boundary:M', { leftArrow: true }).draft.semanticBoundaries, 'K=0 输出全 0; 其他规则', 'unset removes only that rule');
const boundedSpec = missionSpecificationFromForm({ ...bounded, semanticConstraints: ruled.semanticConstraints });
assert.deepEqual(boundedSpec.semanticDraft.edgeCases.behavior, ['M=0 返回空张量', 'K=0 输出全 0']);
assert.deepEqual(boundedSpec.testMatrix.testSpec.correctness.tensors.outputs.map((tensor) => [tensor.name, tensor.dtype, tensor.shape]), [['y', 'float32', ['M']]]);
check('tensor items, constraint toggles and per-dimension zero behavior rewrite the frozen semantic text');
// Multiple benchmark shapes: optional structured items created on the semantics
// page; each named dimension is typed as a number and frozen into the test spec.
const shapeAt = (current) => missionFormFields(current).indexOf('shapeAdd');
const keyOn = (current, field, key, input = '') => editMissionForm({ draft: current, fieldIndex: missionFormFields(current).indexOf(field), key, input });
const typeInto = (current, field, text) => editMissionForm({ draft: current, fieldIndex: missionFormFields(current).indexOf(field), input: text }).draft;
assert.equal(missionFieldStatus(templated, 'shapeAdd').state, 'optional', 'shapes stay optional');
assert.equal(missionSpecificationFromForm(templated).testMatrix.testSpec.benchmark.shapes, undefined, 'no shapes are invented when none are added');
assert.equal(deriveMissionForm(templated, shapeAt(templated), { rows: 30 }).rows.find((row) => row.selected).kind, 'action');
let adding = editMissionForm({ draft: templated, fieldIndex: shapeAt(templated), key: { return: true } });
assert.equal(adding.submit, false, 'Enter on the add row never submits');
assert.deepEqual(adding.draft.benchmarkShapes, [{ name: 'small', dims: {} }], 'a new shape gets a suggested name and no values');
assert.equal(missionFormFields(adding.draft)[adding.fieldIndex], 'shape:0:dim:M', 'focus lands on the first dimension');
assert.deepEqual(missionFormFields(adding.draft).filter((field) => field.startsWith('shape:0')), ['shape:0:name', 'shape:0:dim:M', 'shape:0:dim:K', 'shape:0:dim:N'],
  'one row per named dimension of the declared tensors');
assert.equal(missionFieldStatus(adding.draft, 'shape:0:dim:M').state, 'empty', 'dimension values are required, never pre-filled');
assert.equal(validateMissionDraft({ ...adding.draft, primaryProfile: 'small' }) !== null, true, 'an unfinished shape blocks submission');
let shaped = adding.draft;
shaped = typeInto(shaped, 'shape:0:dim:M', '1a2８');
assert.equal(shaped.benchmarkShapes[0].dims.M, '1a28', 'full-width normalization never strips invalid characters');
assert.equal(missionFieldStatus(shaped, 'shape:0:dim:M').state, 'error');
shaped = typeInto(keyOn(shaped, 'shape:0:dim:M', { ctrl: true }, 'u').draft, 'shape:0:dim:M', '１２８');
shaped = typeInto(typeInto(shaped, 'shape:0:dim:K', '64'), 'shape:0:dim:N', '256');
assert.equal(keyOn(shaped, 'shape:0:dim:K', { rightArrow: true }).draft.benchmarkShapes[0].dims.K, '128', '←→ picks a common size explicitly');
shaped = editMissionForm({ draft: shaped, fieldIndex: shapeAt(shaped), key: { return: true } }).draft;
assert.equal(shaped.benchmarkShapes[1].name, 'medium');
assert.deepEqual(missionFieldOptions(shaped, 'shape:1:name').map((option) => option.value), ['medium', 'large', 'xlarge'], 'name presets skip names already used');
shaped = keyOn(keyOn(shaped, 'shape:1:name', { ctrl: true }, 'u').draft, 'shape:1:name', {}, 'large').draft;
for (const [dim, value] of [['M', '4096'], ['K', '4096'], ['N', '4096']]) shaped = typeInto(shaped, `shape:1:dim:${dim}`, value);
shaped = { ...shaped, primaryProfile: '' };
assert.ok(!missionFormFields(shaped).includes('requiredProfiles'), 'declared shapes replace the profile-name list');
assert.ok(!missionFormFields(shaped).includes('primaryProfile'), 'the primary is marked on a shape row, not picked in a separate row');
assert.equal(missionFieldStatus(shaped, 'shapeAdd').state, 'empty', 'the primary shape is still an explicit pick');
assert.match(missionFieldStatus(shaped, 'shapeAdd').problem, /按 \* 标为主场景/u);
assert.equal(keyOn(shaped, 'shape:1:dim:M', {}, '*').draft.primaryProfile, '', '* marks only from a shape name row');
const marked = keyOn(shaped, 'shape:1:name', {}, '*').draft;
assert.equal(marked.primaryProfile, 'large', '* marks the focused shape as primary');
assert.equal(marked.benchmarkShapes[1].name, 'large', '* is never typed into the name');
assert.equal(missionFieldStatus(marked, 'shapeAdd').state, 'ok');
assert.match(deriveMissionForm(marked, missionFormFields(marked).indexOf('shape:1:name'), { rows: 30 }).rows.find((row) => row.selected).label, /★ 主场景/u);
assert.match(deriveMissionForm(marked, shapeAt(marked), { rows: 30 }).rows.find((row) => row.selected).note.text, /冻结 2 个性能 shape：small, large/u);
const renamedPrimary = keyOn(keyOn(marked, 'shape:1:name', { ctrl: true }, 'u').draft, 'shape:1:name', {}, 'big').draft;
assert.equal(renamedPrimary.primaryProfile, 'big', 'renaming the primary shape keeps the mark');
assert.equal(keyOn(marked, 'shape:1:name', { ctrl: true }, 'd').draft.primaryProfile, '', 'deleting the primary shape clears the mark');
const shapedSpec = missionSpecificationFromForm(marked);
assert.deepEqual(shapedSpec.testMatrix.testSpec.benchmark.requiredProfiles, ['small', 'large']);
assert.equal(shapedSpec.testMatrix.testSpec.benchmark.primaryProfile, 'large');
assert.deepEqual(shapedSpec.testMatrix.testSpec.benchmark.shapes[0], { name: 'small', dims: { M: 128, K: 64, N: 256 }, inputShapes: { a: [128, 64], b: [64, 256] } });
const withDim = (dim, value) => ({ ...shaped, benchmarkShapes: shaped.benchmarkShapes.map((item, index) => (index ? item : { ...item, dims: { ...item.dims, [dim]: value } })) });
assert.equal(missionFieldStatus(withDim('M', '0'), 'shape:0:dim:M').state, 'error', 'a zero-size benchmark shape is refused');
assert.equal(missionFieldStatus(withDim('K', ''), 'shape:0:dim:K').state, 'empty');
const stale = withDim('Z', '4');
assert.ok(missionFormFields(stale).includes('shape:0:dim:Z'), 'a value for a dimension no longer in the tensors stays visible');
assert.match(missionFieldStatus(stale, 'shape:0:dim:Z').problem, /已没有维度 Z/u);
const duplicate = { ...shaped, benchmarkShapes: [shaped.benchmarkShapes[0], { ...shaped.benchmarkShapes[1], name: 'small' }] };
assert.match(missionFieldStatus(duplicate, 'shape:1:name').problem, /重复/u, 'duplicate shape names are refused');
assert.equal(missionFieldStatus({ ...shaped, primaryProfile: 'primary' }, 'shapeAdd').state, 'error', 'the primary must be a declared shape');
assert.equal(validateMissionDraft({ ...shaped, primaryProfile: 'primary' }) !== null, true);
const removed = keyOn(shaped, 'shape:0:dim:N', { ctrl: true }, 'd');
assert.deepEqual(removed.draft.benchmarkShapes.map((item) => item.name), ['large'], 'Ctrl+D deletes the focused shape');
assert.equal(missionFormFields(removed.draft)[removed.fieldIndex], 'shape:0:name');
const cleared = keyOn(removed.draft, 'shape:0:name', { ctrl: true }, 'd');
assert.equal(missionFormFields(cleared.draft)[cleared.fieldIndex], 'shapeAdd', 'deleting the last shape returns to the add row');
assert.ok(missionFormFields(cleared.draft).includes('requiredProfiles'), 'with no shapes the profile-name list is asked again');
assert.match(missionDraftIssue({ ...adding.draft, primaryProfile: 'small' }).message, /「small · M」/u, 'a blocking dimension is named by shape and dimension');
const scalarOnly = { ...shaped, semanticInputs: 's:float32[]@scalar', semanticOutputs: 'y:float32[]@scalar' };
assert.equal(missionFieldStatus(scalarOnly, 'shapeAdd').state, 'error', 'shapes need an input with named dimensions');
const tampered = (edit) => { const copy = structuredClone(shapedSpec); edit(copy.testMatrix.testSpec.benchmark); return copy; };
assert.equal(normalizeGenericMissionSpecification(shapedSpec).testMatrix.testSpec.benchmark.shapes.length, 2, 'a well-formed shaped spec normalizes');
assert.throws(() => normalizeGenericMissionSpecification(tampered((b) => b.shapes.pop())), /benchmark\.shapes/u, 'one shape per required profile');
assert.throws(() => normalizeGenericMissionSpecification(tampered((b) => b.shapes.reverse())), /benchmark\.shapes/u, 'shapes follow the profile order');
assert.throws(() => normalizeGenericMissionSpecification(tampered((b) => { b.shapes[0].inputShapes = {}; })), /benchmark\.shapes/u, 'a shape must name its input tensors');
assert.throws(() => normalizeGenericMissionSpecification(tampered((b) => { b.shapes[0].dims.M = 0; })), /benchmark\.shapes/u, 'imported dims stay positive');
const shapeForm = await mount(React.createElement(CreateMissionForm, { draft: adding.draft, editor: 'shape:0', fieldIndex: missionConfigurationFields(adding.draft, 'shape:0').indexOf('shape:0:dim:M'), viewport: { rows: 30, columns: 110 } }), { rows: 30, columns: 110 });
try {
  assert.match(shapeForm.frame(), /shape 1 名称/u);
  assert.match(shapeForm.frame(), /small · M/u);
  assert.match(shapeForm.frame(), /删除此 shape/u);
  assert.match(shapeForm.frame(), /设为主场景/u);
  assert.doesNotMatch(shapeForm.frame(), /名称: 维度=数值/u, 'no free-text shape syntax is shown');
} finally { await shapeForm.close(); }
check('benchmark shapes are created as items with typed dimension values and frozen into the test spec');

const configKey = (draft, editor, field, key = { return: true }, input = '') => editMissionConfiguration({ draft, editor,
  fieldIndex: missionConfigurationFields(draft, editor).indexOf(field), key, input });
const compactFields = missionConfigurationFields(shaped);
assert.ok(compactFields.includes('configurationSemantics'));
assert.ok(compactFields.includes('configurationShapes'));
assert.ok(!compactFields.some((field) => /^(tensor|shape):/u.test(field)), 'overview contains summaries, never per-axis editors');
const shapesGroup = deriveMissionConfiguration(shaped, missionConfigurationFields(shaped, 'shapes').indexOf('shapeItem:0'), { rows: 24 }, 'shapes');
assert.match(shapesGroup.group, /性能场景/u);
const itemOpen = configKey(shaped, 'semantics', 'tensorItem:inputs:0');
assert.equal(itemOpen.editor, 'tensor:inputs:0');
assert.equal(itemOpen.submit, false);
const itemCopy = configKey(itemOpen.draft, itemOpen.editor, 'item:copy');
assert.match(itemCopy.draft.semanticInputs, /a_copy:/u);
assert.equal(itemOpen.draft.semanticInputs, shaped.semanticInputs, 'copy preserves the source');
const itemBack = editMissionConfiguration({ ...itemCopy, key: { escape: true } });
assert.equal(itemBack.editor, null);
assert.equal(missionConfigurationFields(itemBack.draft)[itemBack.fieldIndex], 'configurationSemantics');
const itemDeleted = configKey(itemCopy.draft, itemCopy.editor, 'item:delete');
assert.equal(itemDeleted.draft.semanticInputs, shaped.semanticInputs);
assert.equal(itemDeleted.editor, null);
const lastDeleted = configKey(validForm, 'tensor:inputs:0', 'item:delete');
assert.equal(lastDeleted.draft.semanticInputs, '');
assert.equal(missionConfigurationFields(lastDeleted.draft)[lastDeleted.fieldIndex], 'configurationSemantics');
const badTensor = { ...validForm, semanticInputs: 'x:float32[?]@contiguous' };
const tensorIssue = missionConfigurationIssue(badTensor);
assert.equal(tensorIssue.editor, 'tensor:inputs:0');
assert.equal(missionConfigurationFields(badTensor, tensorIssue.editor)[tensorIssue.fieldIndex], 'tensor:inputs:0:dim:0');
const primaryDraft = configKey(shaped, 'shape:0', 'item:primary').draft;
assert.equal(primaryDraft.primaryProfile, primaryDraft.benchmarkShapes[0].name);
const shapeCopied = configKey(primaryDraft, 'shape:0', 'item:copy');
assert.equal(shapeCopied.draft.benchmarkShapes.at(-1).name, 'small_copy');
assert.deepEqual(shapeCopied.draft.benchmarkShapes.at(-1).dims, primaryDraft.benchmarkShapes[0].dims);
assert.notEqual(shapeCopied.draft.benchmarkShapes.at(-1).dims, primaryDraft.benchmarkShapes[0].dims);
assert.equal(shapeCopied.draft.benchmarkShapes.at(-1).primary, false);
assert.equal(shapeCopied.draft.primaryProfile, 'small');
assert.equal(configKey(primaryDraft, 'shape:0', 'item:delete').draft.primaryProfile, '');
const maxShapes = { ...primaryDraft, benchmarkShapes: Array.from({ length: 16 }, (_, index) => ({ name: `s${index}`, dims: { M: '128', N: '256', K: '64' } })) };
assert.match(configKey(maxShapes, 'shape:0', 'item:copy').issue, /16/u);
assert.match(configKey(maxShapes, 'shapes', 'shapeAdd').issue, /16/u);
const previewed = configKey(validForm, null, 'configurationReview');
assert.equal(previewed.editor, 'review');
assert.equal(previewed.submit, false);
assert.equal(configKey(validForm, 'review', 'reviewSubmit').submit, true);
assert.equal(configKey(validForm, null, 'goal').submit, false);
assert.equal(configKey(validForm, 'tensor:inputs:0', 'tensor:inputs:0:layout').submit, false);
const nextGroup = configKey(validForm, null, 'operator', { pageDown: true });
assert.equal(missionConfigurationFields(validForm)[nextGroup.fieldIndex], 'configurationSemantics');
assert.equal(deriveMissionConfiguration(validForm, nextGroup.fieldIndex).group, '张量与语义');
check('compact item lifecycle: edit, copy, delete, primary identity, issue routing, group navigation and explicit review');

const square = { ...validForm, semanticInputs: 'x:float32[N,N]@contiguous', semanticOutputs: 'y:float32[N,N]@contiguous',
  benchmarkShapes: [{ name: 'square', dims: { N: '32' }, primary: true }], primaryProfile: 'square' };
assert.equal(missionDraftIssue(square), null, 'a repeated symbol is a legal equality constraint');
assert.deepEqual(missionSpecificationFromForm(square).testMatrix.testSpec.benchmark.shapes[0].inputShapes.x, [32, 32]);
assert.match(missionFieldRow(square, 'tensor:inputs:0:dim:1').note.text, /第 1、2 维均为 N，必须相等/u);
assert.match(deriveMissionConfiguration(square, missionConfigurationFields(square, 'semantics').indexOf('tensorItem:inputs:0'), {}, 'semantics').rows.find((row) => row.selected).note.text, /等长约束/u);
const rectangular = { ...square, semanticInputs: 'x:float32[M,N]@contiguous', semanticOutputs: 'y:float32[N,M]@contiguous', benchmarkShapes: [{ name: 'square', dims: { M: '16', N: '32' } }] };
const rectSpec = missionSpecificationFromForm(rectangular).testMatrix.testSpec;
assert.deepEqual(rectSpec.benchmark.shapes[0].inputShapes.x, [16, 32], 'axis order is preserved');
assert.deepEqual(rectSpec.correctness.tensors.outputs[0].shape, ['N', 'M']);
assert.match(missionFieldRow(rectangular, 'tensor:inputs:0:dim:1').note.text, /共享尺寸 N/u);
assert.equal(missionFormFields(square).filter((field) => field === 'shape:0:dim:N').length, 1, 'one concrete size controls all occurrences');
const emptyDimension = { ...validForm, semanticInputs: 'x:float32[?]@contiguous' };
for (const raw of ['-128', '1.5', 'N+1', '2*N', '1e3', '中文', '9007199254740992']) {
  const changed = on(emptyDimension, 'tensor:inputs:0:dim:0', {}, raw).draft;
  assert.equal(tensorPart(changed, 'inputs', 0, 'dim:0'), raw);
  assert.equal(missionFieldStatus(changed, 'tensor:inputs:0:dim:0').state, 'error', raw);
  assert.equal(missionConfigurationIssue(changed).editor, 'tensor:inputs:0');
}
for (const raw of ['N', 'M', 'batch_size', '_seq2', '0', '128', '9007199254740991']) {
  const changed = on(emptyDimension, 'tensor:inputs:0:dim:0', {}, raw).draft;
  assert.equal(missionFieldStatus(changed, 'tensor:inputs:0:dim:0').state, 'ok', raw);
}
const blankDimension = on(emptyDimension, 'tensor:inputs:0:dim:0', {}, '  ').draft;
assert.ok(missionFormFields(blankDimension).includes('tensor:inputs:0:dim:0'), 'whitespace never turns an unfinished vector into a scalar');
assert.equal(missionFieldStatus(blankDimension, 'tensor:inputs:0:dim:0').state, 'empty');
for (const raw of ['-128', '1.5', '1e3', '1,024', '9007199254740992']) {
  const changed = typeInto({ ...square, benchmarkShapes: [{ name: 'square', dims: {} }] }, 'shape:0:dim:N', raw);
  assert.equal(changed.benchmarkShapes[0].dims.N, raw);
  assert.equal(missionFieldStatus(changed, 'shape:0:dim:N').state, 'error', raw);
}
for (const [field, raw] of [['requestedCases', '3x2'], ['seed', '-1'], ['repeats', '1.5'], ['timeBudget', '1e3'], ['atol', '2.5e-4a']]) {
  const changed = on({ ...validForm, [field]: '' }, field, {}, raw).draft;
  assert.equal(changed[field], raw);
  assert.equal(missionFieldStatus(changed, field).state, 'error', field);
}
for (const symbol of ['constructor', 'toString', '__proto__']) {
  let custom = { ...square, operator: symbol, semanticInputs: `x:float32[${symbol},${symbol}]@contiguous`, semanticOutputs: `y:float32[${symbol}]@contiguous`, benchmarkShapes: [{ name: 'square', dims: {} }] };
  const field = `shape:0:dim:${symbol}`;
  assert.equal(missionFieldRow(custom, field).text, '', 'prototype properties are not user values');
  assert.equal(missionFieldStatus(custom, field).state, 'empty');
  assert.ok(missionFieldOptions(custom, field).length > 0);
  custom = typeInto(custom, field, '16');
  assert.deepEqual(missionSpecificationFromForm(custom).testMatrix.testSpec.benchmark.shapes[0].inputShapes.x, [16, 16]);
  custom = on(custom, `boundary:${symbol}`, { rightArrow: true }).draft;
  assert.ok(custom.semanticBoundaries.includes(`${symbol}=0 返回空张量`));
  assert.doesNotThrow(() => deriveMissionConfiguration(custom, 0));
}
const changedDimension = on(on(rectangular, 'tensor:inputs:0:dim:0', { ctrl: true }, 'u').draft, 'tensor:inputs:0:dim:0', {}, 'B').draft;
assert.equal(missionFieldStatus(changedDimension, 'shape:0:dim:B').state, 'empty', 'new dimensions need new concrete shape values');
const droppedDimension = { ...changedDimension, semanticOutputs: 'y:float32[N,B]@contiguous' };
assert.equal(missionFieldStatus(droppedDimension, 'shape:0:dim:M').state, 'error', 'removed symbols keep stale values visible for repair');
const sameNameRows = await mount(React.createElement(CreateMissionForm, { draft: square, editor: 'tensor:inputs:0', fieldIndex: missionConfigurationFields(square, 'tensor:inputs:0').indexOf('tensor:inputs:0:dim:1'), viewport: { rows: 24, columns: 100 } }));
try { assert.match(sameNameRows.frame(), /等长约束/u); assert.match(sameNameRows.frame(), /必须相等/u); }
finally { await sameNameRows.close(); }
check('dimension equality/order, visible invalid input, integer bounds, arbitrary symbols and stale shape references');

// Rebuild the options after every edit, as the actual UI does. A static options
// assertion missed the M -> N -> M trap caused by promoting the current symbol.
const cyclingDimensions = { ...validForm, semanticInputs: 'x:float32[M,N]@contiguous', semanticOutputs: 'y:float32[M,N]@contiguous' };
for (const side of ['inputs', 'outputs']) {
  for (const axis of [0, 1]) {
    for (const direction of [-1, 1]) {
      const field = `tensor:${side}:0:dim:${axis}`;
      let changed = cyclingDimensions;
      const options = missionFieldOptions(changed, field).map((option) => option.value);
      const start = options.indexOf(tensorPart(changed, side, 0, `dim:${axis}`));
      const visited = new Set();
      for (let step = 1; step <= options.length; step++) {
        changed = on(changed, field, direction > 0 ? { rightArrow: true } : { leftArrow: true }).draft;
        const selected = tensorPart(changed, side, 0, `dim:${axis}`);
        assert.equal(selected, options[(start + direction * step + options.length) % options.length]);
        visited.add(selected);
        assert.equal(tensorPart(changed, side, 0, `dim:${1 - axis}`), axis ? 'M' : 'N', 'only the selected axis changes');
      }
      assert.equal(visited.size, options.length, `${side} axis ${axis + 1}: every option is reachable in both directions`);
      assert.ok(visited.has('B'));
    }
  }
}
const batchDimensions = { ...cyclingDimensions, semanticInputs: 'x:float32[B,M,N]@contiguous', semanticOutputs: 'y:float32[B,M,N]@contiguous', benchmarkShapes: [{ name: 'batch', dims: { B: '4', M: '16', N: '32' }, primary: true }], primaryProfile: 'batch' };
assert.deepEqual(missionSpecificationFromForm(batchDimensions).testMatrix.testSpec.benchmark.shapes[0].inputShapes.x, [4, 16, 32]);
check('dimension choices stay reachable in both directions on every axis; batch-first shapes preserve their order');


for (const rows of [12, 16, 24]) {
  for (let fieldIndex = 0; fieldIndex < missionFormFields(draft).length; fieldIndex++) {
    const view = deriveMissionForm(draft, fieldIndex, { rows });
    assert.equal(view.rows.filter((row) => row.selected).length, 1);
    assert.equal(view.rows.find((row) => row.selected).field, missionFormFields(draft)[fieldIndex]);
  }
  const form = await mount(React.createElement(CreateMissionForm, { draft, presentation: { advancedGroups: ['submit'] }, fieldIndex: missionConfigurationFields(draft, null, { advancedGroups: ['submit'] }).indexOf('timeBudget'), viewport: { rows, columns: 80 } }), { rows, columns: 80 });
  try {
    assert.match(form.text(), /预算毫秒/);
    assert.match(form.text(), /\[Enter\] 下一项/);
    assert.equal(form.writes.some((write) => write.includes('\u001b[2J\u001b[3J\u001b[H')), false, 'bounded form must not scroll/repaint the terminal');
  } finally { await form.close(); }
}
check('every form field reachable and footer visible in 12/16/24 row viewports');

for (const rows of [12, 16, 24]) {
  const managedTensors = { ...built, sourceMode: 'managed' };
  const deletion = await mount(React.createElement(CreateMissionForm, {
    draft: managedTensors, editor: 'tensor:inputs:0', fieldIndex: missionConfigurationFields(managedTensors, 'tensor:inputs:0').indexOf('item:delete'), viewport: { rows, columns: 80 },
  }), { rows, columns: 80 });
  try {
    assert.match(deletion.frame(), /删除此张量/u);
    assert.match(deletion.frame(), /\[Enter\] 删除张量/u);
    assert.match(deletion.frame(), /\[Esc\]/u, 'primary navigation is visible on a narrow terminal');
    assert.doesNotMatch(deletion.frame(), /float16\[M,K\]@contiguous/u);
    assert.ok(deletion.frame().trimEnd().split('\n').length <= rows - 2);
  } finally { await deletion.close(); }
}

for (const rows of [12, 16, 24]) {
  for (const review of [false, true]) {
    const files = Array.from({ length: 23 }, (_, i) => ({ path: `deps/素材-${i}.py`, size: 100 }));
    const picker = await mount(React.createElement(MissionSourcePicker, {
      directory: { path: 'F:/带 空格的源码目录', entries: files.map((file) => ({ path: file.path, name: file.path, directory: false })) },
      index: 22, preview: { files, totalBytes: 2300 }, review, viewport: { rows, columns: 80 },
    }), { rows, columns: 80 });
    try {
      assert.match(picker.frame(), /素材-22.py/);
      assert.match(picker.frame(), /\[确认添加\]/);
      assert.ok(picker.frame().trimEnd().split('\n').length <= rows - 2, picker.frame());
      assert.equal(picker.writes.some((write) => write.includes('\u001b[2J\u001b[3J\u001b[H')), false);
    } finally { await picker.close(); }
  }
}
check('material browser/review remain paged with visible apply/cancel keys at 12/16/24 rows');
assert.equal(inheritedSourceSelection(['F:\\素材'], 'F:\\素材\\deps\\helper.py'), 'F:\\素材');
assert.equal(inheritedSourceSelection(['F:/素材'], 'F:/素材2/helper.py'), null, 'only a real path ancestor includes a selection');

const selection = {
  schemaVersion: 'operator-studio.experience-selection/v1', projectId: 'project-ui', missionId: 'mission-ui', roundId: 'round-2', contextId: 'context-2',
  selected: [{ id: 'experience-ui', version: 3, source: 'execution', useAs: 'observation', reason: 'same-target' }],
  excluded: [{ id: 'older', reason: 'repeated-attempt' }], exclusionReasonsRecorded: true,
};
const evidence = { missionId: 'mission-ui', candidateId: 'candidate-2', patchDigest: 'sha256:current', runId: 'run-2', operation: 'benchmark' };
const experience = { id: 'experience-ui', version: 3, title: 'Measured tiling', source: 'execution', verification: { status: 'observed' }, evidence, content: 'Retain the measured tile.' };
const snapshot = {
  state: { activeMissionId: 'mission-ui', activeProjectId: 'project-ui', missionPaused: true, iterationStats: {
    roundExperienceSelection: selection, roundBudget: { roundId: 'round-2' },
    roundExperience: { projectId: 'project-ui', missionId: 'mission-ui', roundId: 'round-2', contextId: 'context-2', items: [experience] },
  } },
  mission: { id: 'mission-ui', projectId: 'project-ui', hardware: ['ascend-npu'], status: 'ready' },
  health: { testBackend: { kind: 'local-shared-gpu', liveHardware: false } }, tasks: [],
};
const lines = roundExperienceLines(snapshot).join('\n');
assert.match(lines, /reason same-target/);
assert.match(lines, /run run-2/);
assert.match(lines, /candidate candidate-2/);
assert.match(lines, /digest sha256:current/);
assert.match(lines, /excluded older · reason repeated-attempt/);
for (const change of [
  { ...selection, missionId: 'other' }, { ...selection, projectId: 'other' }, { ...selection, roundId: 'other' },
  { ...selection, contextId: 'other' }, { ...selection, schemaVersion: 'future/v2' },
]) {
  const altered = structuredClone(snapshot);
  altered.state.iterationStats.roundExperienceSelection = change;
  assert.doesNotMatch(roundExperienceLines(altered).join('\n'), /same-target|run-2/);
}
assert.match(projectExperienceLines({ experiences: [experience] }).join('\n'), /observed/);
assert.match(projectExperienceLines({ experiences: null }).join('\n'), /No project experiences/);
const dashboard = renderDashboardSnapshot(snapshot);
assert.match(dashboard, /^Acagemm\n/);
assert.match(dashboard, /backend\s+local-shared-gpu/);
assert.match(dashboard, /target\s+ascend-npu/);
assert.doesNotMatch(dashboard, /C550/);
assert.equal(resolveDashboardCommand({ input: 'k', viewModel: deriveTuiViewModel(snapshot) }), 'experiences');
assert.equal(resolveDashboardCommand({ input: 'k', viewModel: deriveTuiViewModel({}) }), null);
check('bound experience reasons/evidence, stale-selection suppression and separate executor/target');

const emptyMemory = structuredClone(snapshot);
Object.assign(emptyMemory.state.iterationStats.roundExperienceSelection, { selected: [], excluded: [], repositoryRevision: 0 });
Object.assign(emptyMemory.state.iterationStats.roundExperience, { items: [], repositoryRevision: 0 });
assert.match(roundExperienceLines(emptyMemory)[0], /读取正常 · 经验库为空/);
const noMatch = structuredClone(emptyMemory);
noMatch.state.iterationStats.roundExperienceSelection.repositoryRevision = 3;
noMatch.state.iterationStats.roundExperience.repositoryRevision = 3;
noMatch.state.iterationStats.roundExperienceSelection.excluded = [{ id: 'expired', reason: 'expired' }];
assert.match(roundExperienceLines(noMatch)[0], /没有适用经验/);
assert.match(roundExperienceLines(noMatch).join('\n'), /expired/);
const factsOnly = structuredClone(noMatch);
factsOnly.state.iterationStats.roundExperienceSelection.experienceCondition = 'facts-only';
assert.match(roundExperienceLines(factsOnly)[0], /必要反馈.*可选经验已关闭/);
const brokenMemory = structuredClone(snapshot);
brokenMemory.state.iterationStats.roundExperienceStatus = { missionId: 'mission-ui', projectId: 'project-ui', roundId: 'round-2',
  status: 'failed', error: { code: 'EXPERIENCE_STORE_CORRUPT', message: 'Store is corrupt; original bytes preserved.' } };
brokenMemory.state.iterationStats.roundExperience.roundId = 'previous-round';
assert.match(roundExperienceLines(brokenMemory)[0], /读取失败.*EXPERIENCE_STORE_CORRUPT/);
assert.doesNotMatch(roundExperienceLines(brokenMemory).join('\n'), /经验库为空|same-target/);
const nextRoundReadFailure = structuredClone(brokenMemory);
nextRoundReadFailure.state.missions = [structuredClone(nextRoundReadFailure.mission)];
nextRoundReadFailure.state.iterationStats.roundExperienceStatus.roundId = 'next-round';
nextRoundReadFailure.state.iterationStats.generationPreparationFailure = {
  schemaVersion: 1, phase: 'experience-read', effectsStarted: false,
  missionId: nextRoundReadFailure.mission.id, projectId: nextRoundReadFailure.mission.projectId,
  sourceRunId: nextRoundReadFailure.state.agent?.runId || null,
  missionBudgetStartedAt: nextRoundReadFailure.state.missionBudgetStartedAt,
  semanticDigest: nextRoundReadFailure.mission.semanticSnapshot?.digest || null, pendingManifestDigest: null,
  roundBudget: { roundId: 'next-round', status: 'active', deadlineAt: '2026-10-05T00:15:00.000Z' },
};
assert.match(roundExperienceLines(nextRoundReadFailure)[0], /读取失败.*EXPERIENCE_STORE_CORRUPT/);
const foreignPreparation = structuredClone(nextRoundReadFailure);
foreignPreparation.state.iterationStats.generationPreparationFailure.sourceRunId = 'another-run';
assert.doesNotMatch(roundExperienceLines(foreignPreparation).join('\n'), /EXPERIENCE_STORE_CORRUPT/);
for (const key of ['missionId', 'projectId', 'roundId']) {
  const foreign = structuredClone(brokenMemory);
  foreign.state.iterationStats.roundExperienceStatus[key] = 'foreign';
  assert.doesNotMatch(roundExperienceLines(foreign).join('\n'), /EXPERIENCE_STORE_CORRUPT/);
}
const declaredMemory = structuredClone(emptyMemory);
declaredMemory.state.iterationStats.roundExperienceStatus = { missionId: 'mission-ui', projectId: 'project-ui', roundId: 'round-2', status: 'ready', targetBasis: 'declared' };
assert.match(roundExperienceLines(declaredMemory).join('\n'), /尚无实际硬件观察/);
const writtenMemory = structuredClone(snapshot);
const feedbackIdentity = { missionId: 'mission-ui', projectId: 'project-ui', manifestDigest: 'manifest', candidateId: 'candidate-2',
  patchDigest: 'patch', sourceRunId: 'source-run', roundId: 'round-1', taskId: 'task', testRunId: 'test' };
writtenMemory.state.iterationStats.pendingFeedback = { ...feedbackIdentity, experienceCollection: { source: 'pending-feedback',
  status: 'recorded', binding: feedbackIdentity, recorded: 1, existing: 0, records: [{ id: 'stored', version: 1, status: 'recorded' }] } };
assert.match(roundExperienceLines(writtenMemory).join('\n'), /新增 1 · 已有 0 · test test/);
writtenMemory.state.iterationStats.lastPendingContinuation = writtenMemory.state.iterationStats.pendingFeedback;
delete writtenMemory.state.iterationStats.pendingFeedback;
assert.match(roundExperienceLines(writtenMemory).join('\n'), /stored v1/);
writtenMemory.state.iterationStats.lastPendingContinuation.experienceCollection.binding = { ...feedbackIdentity, candidateId: 'foreign' };
assert.doesNotMatch(roundExperienceLines(writtenMemory).join('\n'), /stored v1|新增 1/);
writtenMemory.state.workflowRecovery = { commandRecovery: { status: 'blocked', missionId: 'mission-ui',
  failure: { code: 'COMMAND_RECOVERY_QUERY_FAILED', details: { type: 'settle-pending-candidate', cause: 'EXPERIENCE_STORE_CORRUPT' } } } };
assert.match(roundExperienceLines(writtenMemory).join('\n'), /反馈写入待核实.*EXPERIENCE_STORE_CORRUPT/);
check('experience health distinguishes empty, inapplicable, disabled, failed and identity-bound collection/recovery');

for (const [memorySnapshot, expected] of [[emptyMemory, /经验库为空/], [noMatch, /没有适用经验/],
  [factsOnly, /可选经验已关闭/], [brokenMemory, /读取失败/], [nextRoundReadFailure, /读取失败/], [writtenMemory, /反馈写入待核实/]]) {
  const memoryUi = await mount(React.createElement(App, { services: {
    loadTuiState: async () => structuredClone(memorySnapshot),
    selectMission: async () => ({ state: memorySnapshot.state }),
    loadProjectExperiences: async () => ({ repositoryRevision: 3, experiences: [] }),
  } }), { rows: 12, columns: 80 });
  try {
    await until(() => memoryUi.frame().includes('1 个任务'), 'experience-health Mission snapshot is loaded');
    await memoryUi.send('1');
    await until(() => memoryUi.frame().includes('已有 Mission') && memoryUi.frame().includes('1 个任务'), 'Mission list renders before Enter');
    await memoryUi.send('\r');
    await until(() => memoryUi.frame().includes('[M]'), 'Mission selection finishes before opening experience health');
    await memoryUi.send('k');
    await until(() => stripVTControlCharacters(memoryUi.writes.at(-1) || '').includes('Project Experiences'), 'experience health request and frame finish');
    const frame = stripVTControlCharacters([...memoryUi.writes].reverse().find(write => write.includes('Project Experiences')) || '');
    assert.match(frame, expected);
    assert.match(frame, /Esc/);
    assert.ok(frame.trimEnd().split('\n').length <= 10, frame);
  } finally { await memoryUi.close(); }
}
check('real Ink K view exposes health and feedback recovery in 80-column/12-row terminals');

// Real four-round pilot regression: execution observations contain embedded
// newlines. Counting each record's content as one row clipped the panel title.
for (const [columns, rows] of [[110, 30], [80, 12]]) {
  const experiences = Array.from({ length: 4 }, (_, index) => ({ id: `multiline-${index}`, version: 1,
    source: 'execution', verification: { status: 'observed' }, title: `observation ${index}`,
    content: `Bound execution test: passed\r\nMission=mission-ui\nCandidate=candidate-${index}\rDetail remains readable\nEND-OBSERVATION-${index}` }));
  const panel = await mount(React.createElement(App, { services: {
    loadTuiState: async () => structuredClone(snapshot), selectMission: async () => ({ state: snapshot.state }),
    loadProjectExperiences: async () => ({ repositoryRevision: 4, experiences }),
  } }), { columns, rows });
  try {
    await until(() => panel.frame().includes('1 个任务'), 'Mission list is loaded before navigating');
    await panel.send('1'); await panel.send('\r');
    await until(() => panel.frame().includes('[M]'), 'Mission selection finishes before opening K');
    await panel.send('k');
    await until(() => stripVTControlCharacters(panel.writes.at(-1) || '').includes('Project Experiences'), 'experience request and frame finish before paging');
    let lastFrame = '';
    for (let page = 0; page < 20; page++) {
      lastFrame = stripVTControlCharacters([...panel.writes].reverse().find(write => write.includes('[Esc]')) || '');
      assert.match(lastFrame, /Project Experiences/, `${columns}x${rows} title must remain visible on every page`);
      assert.ok(lastFrame.trimEnd().split('\n').length <= rows - 2, lastFrame);
      if (lastFrame.includes('END-OBSERVATION-3')) break;
      await panel.send('\u001b[6~');
    }
    assert.match(lastFrame, /END-OBSERVATION-3/, 'Every physical content line is reachable by scrolling');
    await panel.send('\u001b');
    await until(() => panel.frame().includes('[M]'), 'Esc returns to dashboard after viewing multiline observations');
  } finally { await panel.close(); }
}
check('multiline learned observations keep K header/footer visible and all content scrollable at 110x30 and 80x12');

// Canonical report with more history than one small terminal can display.
const historyRecords = [traceRecord('mission', snapshot.mission, snapshot.mission.id, snapshot.mission),
  ...Array.from({ length: 26 }, (_, index) => traceRecord('agent-run', snapshot.mission, `history-run-${index}`, {
    runId: `history-run-${index}`, roundId: `round-${index}`, status: index === 25 ? 'failed' : 'completed',
    startedAt: `2026-10-04T12:${String(index).padStart(2, '0')}:00Z`,
    ...(index === 25 ? { error: { code: 'PROVIDER_503', message: 'Provider unavailable' } } : {}),
  }))];
const historyReport = buildIterationEvaluation({ missionId: snapshot.mission.id, records: historyRecords,
  source: { snapshotAt: '2026-10-04T13:00:00Z', coverage: { status: 'recording', priorHistory: 'available-snapshot-only' } } });
const historyDocument = { schemaVersion: 'operator-studio.iteration-evaluation-export/v1', report: historyReport,
  records: historyRecords, markdown: renderIterationEvaluationMarkdown(historyReport) };
assert.equal(assertMissionHistory(historyDocument, snapshot.mission.id), historyDocument);
assert.throws(() => assertMissionHistory(historyDocument, 'foreign'), { code: 'MISSION_HISTORY_IDENTITY_MISMATCH' });
assert.throws(() => assertMissionHistory({ ...historyDocument, records: [{ missionId: 'foreign' }] }, snapshot.mission.id), { code: 'MISSION_HISTORY_IDENTITY_MISMATCH' });
assert.match(missionHistoryLines(historyDocument).join('\n'), /Token：未知 · 费用：未知/);
assert.match(missionHistoryLines(historyDocument, 2).join('\n'), /暂无候选性能/);
assert.match(missionHistoryLines(historyDocument, 3).join('\n'), /选择 未知/);
assert.match(missionHistoryLines(historyDocument, 4).join('\n'), /PROVIDER_503/);
assert.match(missionHistoryLines({ ...historyDocument, records: [...historyRecords,
  traceRecord('candidate', snapshot.mission, 'candidate-history', { id: 'candidate-history', sourceRunId: 'history-run-0',
    patchDigest: 'sha256:patch', change: 'run.py', hypothesis: 'Fuse affine and activation', decisionReason: 'No stable timing yet' })] }, 1).join('\n'),
  /Fuse affine and activation/);
assert.equal(resolveDashboardCommand({ input: 'i', viewModel: deriveTuiViewModel(snapshot) }), 'history');
let historyReads = 0, exportedHistory = null, failHistoryRead = false;
const historyUi = await mount(React.createElement(App, { services: {
  loadTuiState: async () => structuredClone(snapshot),
  selectMission: async () => ({ state: snapshot.state }),
  loadMissionHistory: async id => { assert.equal(id, snapshot.mission.id); historyReads++; if (failHistoryRead) throw new Error('TRACE_STORE_UNAVAILABLE'); return structuredClone(historyDocument); },
  exportMissionHistory: async (id, document) => { assert.equal(id, snapshot.mission.id); exportedHistory = document; return 'history-fixture.json'; },
} }), { rows: 12, columns: 80 });
const historyFrame = () => stripVTControlCharacters([...historyUi.writes].reverse().find(write => write.includes('Mission History')) || '');
try {
  await historyUi.send('1'); await historyUi.send('\r'); await historyUi.send('i');
  assert.equal(historyReads, 1); assert.match(historyFrame(), /先前历史/);
  assert.match(historyFrame(), /Esc/); assert.ok(historyFrame().trimEnd().split('\n').length <= 10, historyFrame());
  await historyUi.send('2'); assert.match(historyFrame(), /history-run-0/);
  await historyUi.send('\u001b[6~'); assert.match(historyFrame(), /history-run-1/);
  await historyUi.send('5'); assert.match(historyFrame(), /PROVIDER_503/);
  await historyUi.send('e'); assert.deepEqual(exportedHistory, historyDocument, 'Export retains exactly the displayed full snapshot');
  failHistoryRead = true; await historyUi.send('r'); assert.match(historyFrame(), /TRACE_STORE_UNAVAILABLE/);
  assert.match(historyFrame(), /PROVIDER_503/, 'Failed refresh retains the previous identified snapshot');
  await historyUi.send('\u001b'); assert.match(historyUi.frame(), /当前步骤/);
} finally { await historyUi.close(); }
check('real Ink I history: canonical full records, small viewport, paging, failure visibility, exact export and refresh error');

const missionA = { ...snapshot.mission, id: 'mission-a', title: 'Alpha', goal: 'Optimize affine', repository: 'F:/source/alpha', implementation: { id: 'pytorch-python' }, missionPaused: true };
const missionB = { ...missionA, id: 'mission-b', title: 'Beta', implementation: { id: 'triton' }, hardware: ['nvidia-gpu'] };
let navigationSnapshot = { ...structuredClone(snapshot), mission: missionA, state: { ...structuredClone(snapshot.state), activeMissionId: missionA.id, missions: [missionA, missionB] } };
const manyMissions = Array.from({ length: 23 }, (_, index) => ({ ...missionB, id: `mission-${index}`, title: `Task ${index}` }));
for (const rows of [12, 16, 24]) {
  for (const screen of ['home', 'missions']) {
    const entry = await mount(React.createElement(MissionEntry, { screen, loaded: true, selectedId: 'mission-22', snapshot: { state: { missions: manyMissions } }, viewport: { rows, columns: 80 } }), { rows, columns: 80 });
    try {
      assert.match(entry.frame(), screen === 'home' ? /进入已有 Mission/ : /› Task 22/);
      assert.match(entry.frame(), /\[Enter\]/);
      assert.ok(entry.frame().trimEnd().split('\n').length <= rows - 2, entry.frame());
      assert.equal(entry.writes.some(write => write.includes('\u001b[2J\u001b[3J\u001b[H')), false);
    } finally { await entry.close(); }
  }
}
assert.equal(missionEntryRows(navigationSnapshot)[0].language, 'PyTorch Python', 'persisted adapter id is displayed');
for (const [loopStatus, expected] of [['needs_human', 'needs_human'], ['stopped', 'stopped'], ['paused_budget', 'paused']]) {
  const changed = structuredClone(navigationSnapshot);
  changed.state.iterationStats.loopStatus = loopStatus;
  assert.equal(missionEntryRows(changed)[0].status, expected, 'entry shares workspace status semantics');
}
const waitingEntry = { state: { missions: [{ ...missionB, iterationStats: { pendingValidation: { missionId: missionB.id, status: 'awaiting_backend' } } }] } };
assert.equal(missionEntryRows(waitingEntry)[0].status, 'awaiting_backend');
waitingEntry.state.missions[0].iterationStats.pendingValidation.missionId = 'foreign';
assert.equal(missionEntryRows(waitingEntry)[0].status, 'paused', 'foreign pending evidence never labels this Mission as waiting');
check('home/list fit 12/16/24 rows; selection remains visible across 23 paged Missions');

const pagedEntry = await mount(React.createElement(App, { services: { loadTuiState: async () => ({ state: { missions: manyMissions }, tasks: [] }) } }), { rows: 12, columns: 80 });
try {
  await pagedEntry.send('1');
  await pagedEntry.send('\u001b[6~');
  assert.match(pagedEntry.frame(), /› Task 5/);
  await pagedEntry.send('\u001b[5~');
  assert.match(pagedEntry.frame(), /› Task 0/);
  await pagedEntry.send('\u001b[A');
  assert.match(pagedEntry.frame(), /› Task 0/, 'navigation stays inside the list');
} finally { await pagedEntry.close(); }
check('real Ink PageDown/PageUp page a small viewport without selecting a Mission');

const selectionCalls = [];
let resolveSelection;
let selectionFailure = false;
let forbiddenCalls = 0;
const navigationServices = {
  loadTuiState: async () => structuredClone(navigationSnapshot),
  selectMission: async (id) => {
    selectionCalls.push(id);
    if (selectionFailure) throw new Error('MISSION_NOT_FOUND: deleted Mission');
    if (resolveSelection) await new Promise(resolve => { resolveSelection = resolve; });
    const mission = navigationSnapshot.state.missions.find(item => item.id === id);
    navigationSnapshot = { ...navigationSnapshot, mission, state: { ...navigationSnapshot.state, activeMissionId: id } };
    return { state: structuredClone(navigationSnapshot.state) };
  },
  runDoctor: async () => { forbiddenCalls++; throw new Error('unexpected doctor'); },
  resumeMission: async () => { forbiddenCalls++; throw new Error('unexpected resume'); },
  stopMission: async () => { forbiddenCalls++; throw new Error('unexpected stop'); },
  publishMissionDraft: async () => { forbiddenCalls++; throw new Error('unexpected creation'); },
};
const navigation = await mount(React.createElement(App, { services: navigationServices }));
try {
  assert.match(navigation.frame(), /任务入口/);
  assert.doesNotMatch(navigation.frame(), /─ 工作流 |任务概况|C550/);
  assert.deepEqual(selectionCalls, [], 'startup does not select a Mission');
  await navigation.send('\r');
  assert.match(navigation.frame(), /已有 Mission/);
  assert.deepEqual(selectionCalls, [], 'showing the list is read-only');
  await navigation.send('\u001b[B');
  assert.match(navigation.frame(), /› Beta/);
  navigationSnapshot.state.missions.reverse();
  await delay(1600);
  assert.match(navigation.frame(), /› Beta/, 'background reorder preserves focused Mission identity');
  resolveSelection = true;
  await navigation.send('\r');
  await navigation.send('\r');
  await navigation.send('\u001b');
  await navigation.send('n');
  assert.deepEqual(selectionCalls, ['mission-b'], 'pending selection ignores repeat Enter and navigation');
  assert.match(navigation.frame(), /正在打开任务/);
  resolveSelection();
  resolveSelection = null;
  await until(() => navigation.frame().includes('当前步骤'), 'selection opens the workspace');
  assert.match(navigation.frame(), /Acagemm\s+mission-b · Beta/);
  assert.equal(navigationSnapshot.state.activeMissionId, 'mission-b');
  assert.match(navigation.frame(), /\[M\]/);
  await navigation.send('\u001b');
  assert.match(navigation.frame(), /已有 Mission/);
  await navigation.send('n');
  assert.match(navigation.frame(), /创建任务 · 通用配置/);
  await navigation.send('\u001b');
  assert.match(navigation.frame(), /已有 Mission/, 'cancel new Mission returns to its parent');
  await navigation.send('\u001b[B');
  selectionFailure = true;
  await navigation.send('\r');
  await until(() => navigation.frame().includes('MISSION_NOT_FOUND'), 'failed selection becomes visible');
  assert.match(navigation.frame(), /MISSION_NOT_FOUND/);
  assert.match(navigation.frame(), /已有 Mission/);
  assert.equal(navigationSnapshot.state.activeMissionId, 'mission-b', 'failed selection retains the actual active Mission');
  selectionFailure = false;
  await navigation.send('\r');
  await until(() => navigation.frame().includes('当前步骤') && /Acagemm\s+mission-a · Alpha/u.test(navigation.frame()),
    'selection retry finishes before inspecting the active workspace');
  assert.match(navigation.frame(), /Acagemm\s+mission-a · Alpha/);
  assert.equal(navigationSnapshot.state.activeMissionId, 'mission-a');
  navigationSnapshot = { ...navigationSnapshot, mission: missionB, state: { ...navigationSnapshot.state, activeMissionId: 'mission-b' } };
  await until(() => navigation.frame().includes('当前活动任务已变化'), 'external active Mission changes return to selection');
  assert.doesNotMatch(navigation.frame(), /当前步骤/);
  await navigation.send('\u001b');
  assert.match(navigation.frame(), /任务入口/);
  await navigation.send('2');
  assert.match(navigation.frame(), /创建任务/);
  await navigation.send('\u001b');
  assert.match(navigation.frame(), /任务入口/);
  assert.equal(forbiddenCalls, 0, 'navigation never runs doctor/start/stop or creates a Mission');
} finally { await navigation.close(); }
check('real Ink navigation: explicit select, identity-stable refresh, duplicate guard, back/cancel, failure and external switch');

const emptyEntry = await mount(React.createElement(App, { services: { loadTuiState: async () => ({ state: { missions: [] }, tasks: [] }) } }));
try {
  assert.match(emptyEntry.frame(), /0 个任务/);
  await emptyEntry.send('\r');
  assert.match(emptyEntry.frame(), /创建任务/, 'first Enter on an empty client offers new Mission');
  await emptyEntry.send('\u001b');
  await emptyEntry.send('1');
  assert.match(emptyEntry.frame(), /还没有 Mission/);
} finally { await emptyEntry.close(); }
const unavailableEntry = await mount(React.createElement(App, { services: { loadTuiState: async () => { throw new Error('Runtime unavailable'); } } }));
try {
  assert.match(unavailableEntry.frame(), /Runtime unavailable/);
  await unavailableEntry.send('1');
  await unavailableEntry.send('\r');
  assert.match(unavailableEntry.frame(), /正在读取任务/);
  assert.doesNotMatch(unavailableEntry.frame(), /当前步骤/);
  await unavailableEntry.send('n');
  assert.match(unavailableEntry.frame(), /创建任务/, 'draft editing remains available while disconnected');
} finally { await unavailableEntry.close(); }
check('empty client defaults to creation; disconnected client allows editing and never opens a phantom workspace');

let preparationState = { missions: [], missionDrafts: [], activeMissionId: null };
const draftSaves = [];
const preparationUi = await mount(React.createElement(App, { services: {
  loadTuiState: async () => ({ state: structuredClone(preparationState), tasks: [] }),
  saveMissionConfigurationDraft: async (form) => {
    draftSaves.push(structuredClone(form));
    const draft = { id: 'DRAFT_ui', revision: draftSaves.length, form: structuredClone(form) };
    preparationState.missionDrafts = [draft];
    return { state: structuredClone(preparationState), draft };
  },
  loadMissionConfigurationDraft: async (id) => ({ draft: structuredClone(preparationState.missionDrafts.find((draft) => draft.id === id)) }),
  selectMission: async () => { throw new Error('drafts must not select a runtime Mission'); },
  publishMissionDraft: async () => { throw new Error('incomplete draft must not publish'); },
} }));
try {
  await preparationUi.send('n');
  const initialFields = missionConfigurationFields(createMissionDraft());
  for (let index = 0; index < initialFields.indexOf('operator'); index++) await preparationUi.send('\t');
  await preparationUi.send('custom_kernel');
  await preparationUi.send('\t');
  await preparationUi.send('reduce latency');
  await preparationUi.send('\u0013');
  await until(() => preparationUi.frame().includes('草稿已保存'), 'draft save finishes before reading its frame');
  assert.match(preparationUi.frame(), /草稿已保存/u);
  assert.match(preparationUi.frame(), /待配置/u);
  assert.equal(draftSaves[0].language, 'pytorch-python', 'new drafts retain the visible recommended language');
  await preparationUi.send('\r');
  await until(() => preparationUi.frame().includes('继续配置任务'), 'saved draft reopens');
  assert.match(preparationUi.frame(), /继续配置任务/u);
  assert.match(preparationUi.frame(), /custom_kernel/u);
  await preparationUi.send('\r');
  assert.match(preparationUi.frame(), /必填|请选择/u, 'incomplete promotion stays in the editor');
  await preparationUi.send('\u0013');
  assert.equal(draftSaves[1].draftId, 'DRAFT_ui');
  assert.equal(draftSaves[1].draftRevision, 1);
  assert.equal(preparationState.missionDrafts.length, 1);
  assert.equal(preparationState.activeMissionId, null);
} finally { await preparationUi.close(); }
check('real Ink Ctrl+S saves incomplete preparation, list reopens it and full submission still validates');

// A user starts from the baseline row itself, without discovering sourceFiles first.
// Exercise the actual Ink controller, picker apply/cancel and persisted draft DTO.
for (const names of [['run.py'], ['run.py', 'oracle.py'], ['oracle.py', 'reference.py']]) {
  const initial = { ...createMissionDraft(), baselineMode: 'file', operator: 'row_softmax', target: 'nvidia-gpu', language: 'pytorch-python' };
  const record = { id: 'DRAFT_baseline', revision: 1, form: initial };
  let saved;
  const baselineUi = await mount(React.createElement(App, { services: {
    loadTuiState: async () => ({ state: { missions: [], missionDrafts: [record], activeMissionId: null }, tasks: [] }),
    loadMissionConfigurationDraft: async () => ({ draft: structuredClone(record) }),
    listMissionSourceDirectory: async () => ({ path: 'F:/素材', entries: names.map(name => ({ name, path: `F:/素材/${name}`, directory: false })) }),
    previewMissionSources: async selections => reviewedPreview(selections, selections.map(value => ({ path: value.split('/').at(-1), size: 100, digest: 'baseline-preview' }))),
    saveMissionConfigurationDraft: async (form) => {
      saved = structuredClone(form);
      return { state: { missions: [], missionDrafts: [record], activeMissionId: null }, draft: record };
    },
    publishMissionDraft: async () => { throw new Error('picker must not create or run a Mission'); },
  } }));
  try {
    await baselineUi.send('1'); await baselineUi.send('\r');
    await until(() => baselineUi.frame().includes('继续配置任务'), 'baseline draft reopens');
    for (let index = 0; index < missionConfigurationFields(initial).indexOf('baselineFile'); index++) await baselineUi.send('\t');
    assert.match(baselineUi.frame(), /尚无可选基线/u);
    await baselineUi.send('\r');
    assert.match(baselineUi.frame(), /选择独立基线/u);
    await baselineUi.send('\u001b');
    assert.match(baselineUi.frame(), /尚无可选基线/u, 'cancel keeps draft and focus');
    await baselineUi.send('\r');
    const eligible = names.filter(name => name !== 'run.py');
    if (names[0] === 'run.py') {
      assert.match(baselineUi.frame(), /不可选：候选实现入口/u);
      await baselineUi.send('\r');
      assert.match(baselineUi.frame(), /不能作为独立基线/u);
    }
    if (eligible.length) {
      for (let index = 0; index < names.indexOf('oracle.py'); index++) await baselineUi.send('\u001b[B');
      await baselineUi.send('\r');
      assert.match(baselineUi.frame(), /确认文件边界/u, 'selecting a new baseline requires final source review');
      await baselineUi.send('\u0013');
      await until(() => /● oracle.py/u.test(baselineUi.frame()), 'confirmed source review settles before baseline assertion');
      assert.match(baselineUi.frame(), /● oracle.py/u, 'confirmed review binds the explicit file');
      await baselineUi.send('\r'); await baselineUi.send('\u001b');
      assert.match(baselineUi.frame(), /● oracle.py/u, 'cancel replacement retains the oracle');
    } else await baselineUi.send('\u001b');
    await baselineUi.send('\u0013');
    await until(() => !!saved, 'selected baseline is saved through the existing draft API');
    assert.equal(saved.baselineFile, eligible.length ? 'oracle.py' : '');
    assert.deepEqual(saved.importedFiles.map(file => file.path), eligible.length ? ['oracle.py'] : []);
  } finally { await baselineUi.close(); }
}
check('real Ink baseline-row import supports cancel, excludes run.py, binds only the explicitly selected oracle');

// Real directory previews combined with Ink: folder confirmation, inherited
// baseline identity, source removal, cancellation and preview-error recovery.
{
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { default: os } = await import('node:os');
  const { default: path } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const { listMissionSourceDirectory, inspectMissionSources } = await import('../tools/local-c500-tester/mission-sources.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'tui-source-picker-'));
  const source = path.join(root, '算子 素材');
  await mkdir(path.join(source, 'deps'), { recursive: true });
  await writeFile(path.join(source, 'run.py'), 'def run(i): return i\n');
  await writeFile(path.join(source, 'deps', 'oracle.py'), '# independent oracle fixture\n');
  // Own the Git boundary even when TEMP is inside an ignored repository path.
  // Ordinary fixture files must not inherit the caller's .gitignore rules.
  const initialized = spawnSync('git', ['init', '--quiet', root], { encoding: 'utf8', windowsHide: true });
  assert.equal(initialized.status, 0, initialized.error?.message || initialized.stderr);
  const sourceCaptures = [], pickerWarnings = [], originalConsoleError = console.error;
  console.error = (...args) => { pickerWarnings.push(args.map(String).join(' ')); originalConsoleError(...args); };
  const initial = { ...createMissionDraft(), baselineMode: 'file', operator: 'row_softmax', target: 'nvidia-gpu', language: 'pytorch-python' };
  const record = { id: 'DRAFT_directory', revision: 1, form: initial };
  let saved, rejectPreview = false;
  const browser = await mount(React.createElement(App, { services: {
    loadTuiState: async () => ({ state: { missions: [], missionDrafts: [record], activeMissionId: null }, tasks: [] }),
    loadMissionConfigurationDraft: async () => ({ draft: structuredClone(record) }),
    listMissionSourceDirectory: async location => listMissionSourceDirectory(location === process.cwd() ? source : location),
    previewMissionSources: async (selections, options) => {
      if (rejectPreview) throw new Error('测试：素材读取失败');
      const { contents, ...preview } = await inspectMissionSources(selections, options); return preview;
    },
    saveMissionConfigurationDraft: async form => { saved = structuredClone(form); return { state: { missions: [], missionDrafts: [record], activeMissionId: null }, draft: record }; },
  } }));
  const sendKey = browser.send;
  browser.send = async input => { await sendKey(input); await until(() => !browser.frame().includes('正在检查素材'), 'filesystem preview finishes before next key'); };
  const action = async index => { for (let i = 0; i <= index; i++) await browser.send('\t'); await browser.send('\r'); };
  const basicFields = missionConfigurationFields(initial), advancedPresentation = { advancedGroups: ['materials'] };
  const fields = missionConfigurationFields(initial, null, advancedPresentation);
  const openSourceRow = async () => {
    for (let i = 0; i < basicFields.indexOf('configurationAdvanced:materials'); i++) await browser.send('\t');
    await browser.send('\r');
    for (let i = fields.indexOf('configurationAdvanced:materials'); i < fields.indexOf('sourceFiles'); i++) await browser.send('\t');
    await browser.send('\r');
  };
  try {
    await browser.send('1'); await browser.send('\r');
    await openSourceRow();
    await action(3); // Common locations, all chosen visually.
    assert.match(browser.frame(), /项目目录/u); assert.match(browser.frame(), /用户目录/u);
    await browser.send('\r'); // Project location returns to the real fixture directory.
    await action(1); // Use current folder -> preview, does not apply yet.
    assert.match(browser.frame(), /deps\/oracle.py/u);
    await browser.send('\u001b');
    assert.match(browser.frame(), /可选 · Enter/u, 'cancel folder preview preserves empty draft');
    await browser.send('\r');
    rejectPreview = true; await action(1);
    assert.match(browser.frame(), /素材读取失败/u, 'failed import remains actionable');
    rejectPreview = false; await browser.send('\r'); // retry focused folder action
    assert.match(browser.frame(), /deps\/oracle.py/u);
    await action(4); // Visible confirm button, no Ctrl+S.
    assert.match(browser.frame(), /2 个文件/u);
    sourceCaptures.push({ case: 'ordinary-folder-confirmed', frame: browser.frame() });
    for (let i = 0, steps = (fields.indexOf('baselineFile') - fields.indexOf('sourceFiles') + fields.length) % fields.length; i < steps; i++) await browser.send('\t');
    await browser.send('\r');
    await browser.send('\u001b[B'); await browser.send('\r'); // deps, after parent row
    await browser.send('\u001b[B'); await browser.send('\r'); // oracle.py, binds immediately
    assert.match(browser.frame(), /deps\/oracle.py/u);
    // Re-open and explicitly remove the baseline, leaving source selections intact.
    await browser.send('\r'); await action(3);
    assert.match(browser.frame(), /● 稍后配置/u);
    await browser.send('\r'); await action(1); // existing files
    await browser.send('\r');
    assert.match(browser.frame(), /deps\/oracle.py/u);
    await browser.send('\u0013'); await until(() => !!saved, 'folder-backed baseline draft saved');
    assert.equal(saved.baselineFile, 'deps/oracle.py');
    assert.deepEqual(saved.sourceSelections, [source]);
    assert.deepEqual(saved.importedFiles.map(file => file.path), ['deps/oracle.py', 'run.py']);
    // Reopen the saved draft and remove the source folder through the visible list.
    record.form = saved; saved = null;
    await browser.send('\r');
    await openSourceRow(); await action(2); await browser.send('\r');
    assert.match(browser.frame(), /0 个确认素材/u);
    await action(4);
    await browser.send('\u0013'); await until(() => !!saved, 'removed source saved');
    assert.deepEqual(saved.importedFiles, []);
    assert.equal(saved.baselineFile, '', 'removing its source clears dangling baseline');
    sourceCaptures.push({ case: 'removed-folder-clears-baseline', importedFiles: saved.importedFiles, baselineFile: saved.baselineFile });

    // Ignored materials require visible, per-file opt-in. Keep the same real
    // directory and keyboard controller; do not bypass the import policy.
    await writeFile(path.join(root, '.gitignore'), '算子 素材/**\n');
    record.form = saved; saved = null;
    await browser.send('\r');
    await openSourceRow(); await action(3); await browser.send('\r'); await action(1);
    assert.match(browser.frame(), /0 个确认素材 · 2 项排除/u);
    assert.match(browser.frame(), /gitignore 默认排除/u);
    sourceCaptures.push({ case: 'ignored-folder-default-excluded', frame: browser.frame() });
    const selectExcluded = async filename => {
      for (let attempt = 0; attempt < 8 && !browser.frame().includes('▌ × ' + filename); attempt++) await browser.send('\u001b[B');
      assert.ok(browser.frame().includes('▌ × ' + filename), 'focus the excluded row, not a generated row: ' + filename);
      await browser.send('\r');
    };
    await selectExcluded('deps/oracle.py');
    assert.match(browser.frame(), /1 个确认素材 · 1 项排除/u);
    await selectExcluded('run.py');
    assert.match(browser.frame(), /2 个确认素材 · 0 项排除/u);
    sourceCaptures.push({ case: 'ignored-files-explicitly-selected', frame: browser.frame() });
    await action(4); assert.match(browser.frame(), /2 个文件/u);
    await browser.send('\u0013'); await until(() => !!saved, 'explicit ignored selections saved through draft API');
    assert.deepEqual(saved.importedFiles.map(file => file.path), ['deps/oracle.py', 'run.py']);
    assert.deepEqual([...saved.sourcePolicy.includeIgnoredPaths].sort(), ['deps/oracle.py', 'run.py']);
    assert.equal(saved.baselineFile, '', 'source confirmation does not implicitly select a baseline');
    sourceCaptures.push({ case: 'explicit-selection-draft-saved', importedFiles: saved.importedFiles,
      includeIgnoredPaths: saved.sourcePolicy.includeIgnoredPaths, sourceReviewDigest: saved.sourceReviewDigest, baselineFile: saved.baselineFile });
    assert.equal(pickerWarnings.filter(text => text.includes('same key')).length, 0, 'included/excluded/generated rows need separate React identities');
  } finally {
    await browser.close();
    console.error = originalConsoleError;
    if (process.env.OPERATOR_UX_REVIEW_SOURCE_CAPTURE_FILE) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(process.env.OPERATOR_UX_REVIEW_SOURCE_CAPTURE_FILE, JSON.stringify({
        scope: 'Actual Ink keyboard path + real directory previews; hermetic temporary Git repository; no Runtime/model/GPU/listener',
        captures: sourceCaptures, duplicateKeyWarnings: pickerWarnings.filter(text => text.includes('same key')),
      }, null, 2) + '\n');
    }
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith('tui-source-picker-'));
    await rm(root, { recursive: true, force: true });
  }
}
check('real filesystem + Ink: hermetic folder confirm/cancel/recovery, nested baseline/removal and explicit gitignored-file opt-in');

let doctorCalls = 0;
const submissions = [];
const experienceReads = [];
let rejectSubmission = false;
let releaseSubmission;
const services = {
  listMissionSourceDirectory: async () => ({ path: 'F:/素材', entries: [{ name: 'reference.py', path: 'F:/素材/reference.py', directory: false }] }),
  previewMissionSources: async selections => reviewedPreview(selections, selections.length ? [{ path: 'reference.py', size: 100, digest: 'test-preview' }] : []),
  loadTuiState: async () => structuredClone(snapshot),
  publishMissionDraft: async (input) => {
    submissions.push(structuredClone(input));
    if (rejectSubmission) throw new Error('SPEC_TESTS_INVALID: frozen tests required');
    if (releaseSubmission) await new Promise((resolve) => { releaseSubmission = resolve; });
    return { state: snapshot.state, missionId: 'mission-ui' };
  },
  runDoctor: async () => { doctorCalls++; return { checks: { cudaAllocation: { status: 'failed', detail: 'no GPU available' } }, status: 'failed' }; },
  loadProjectExperiences: async (projectId) => { experienceReads.push(projectId); return { repositoryRevision: 7, experiences: [experience] }; },
};
const ui = await mount(React.createElement(App, { services }));
let config = { draft: createMissionDraft(), fieldIndex: 0, editor: null, presentation: { advancedGroups: [] } };
const press = async (input, key = {}) => {
  const next = editMissionConfiguration({ ...config, input, key });
  const sequence = key.ctrl ? String.fromCharCode(input.charCodeAt(0) - 96)
    : key.return ? '\r' : key.tab ? '\t' : key.escape ? '\u001b'
      : key.rightArrow ? '\u001b[C' : key.leftArrow ? '\u001b[D' : input;
  await ui.send(sequence);
  config = { ...next, presentation: { ...config.presentation, advancedGroups: next.advancedGroups ?? config.presentation.advancedGroups } };
};
const go = async (field) => {
  let fields = missionConfigurationFields(config.draft, config.editor, config.presentation);
  if (!fields.includes(field)) {
    if (config.editor) { await press('', { escape: true }); return go(field); }
    if (missionConfigurationFields(config.draft, 'semantics').includes(field)) {
      await go('configurationSemantics'); await press('', { return: true }); return go(field);
    }
    if (missionConfigurationFields(config.draft, 'shapes').includes(field)) {
      await go('configurationShapes'); await press('', { return: true }); return go(field);
    }
    for (const group of ['materials', 'tests', 'submit']) {
      if (!config.presentation.advancedGroups.includes(group)
        && missionConfigurationFields(config.draft, null, { advancedGroups: [...config.presentation.advancedGroups, group] }).includes(field)) {
        await go(`configurationAdvanced:${group}`); await press('', { return: true }); return go(field);
      }
    }
  }
  assert.ok(fields.includes(field), `reachable: ${field} in ${config.editor || 'overview'}`);
  for (let count = 0; fields[config.fieldIndex] !== field; count++) {
    assert.ok(count < fields.length, `focus reaches ${field}`);
    await press('', { tab: true });
  }
};
const review = async () => {
  await go('configurationReview'); await press('', { return: true });
  assert.match(ui.frame(), /提交预览/);
  await go('reviewSubmit');
};
const submit = async () => { await review(); await press('', { return: true }); };
const reopen = async () => {
  await ui.send('p');
  config = { ...config, editor: null, fieldIndex: missionConfigurationFields(config.draft, null, config.presentation).indexOf('configurationReview') };
};
try {
  assert.match(ui.text(), /Acagemm/);
  assert.equal(doctorCalls, 0, 'opening the app never runs hardware diagnosis');
  await ui.send('p'); await go('operator'); await press('', { return: true });
  assert.equal(submissions.length, 0, 'Enter on a normal field only advances focus');
  await submit();
  assert.match(ui.frame(), /「算子」必填 \(required\)；另有 \d+ 项待处理/);
  const invalid = missionConfigurationIssue(config.draft, config.presentation);
  config = { ...config, ...invalid, presentation: { ...config.presentation, advancedGroups: invalid.advancedGroups } };
  assert.equal(submissions.length, 0, 'invalid drafts never reach an API mutation');
  await go('sourceFiles'); await press('', { return: true });
  assert.match(ui.frame(), /添加源码素材/);
  await ui.send(' '); await ui.send('\t');
  assert.match(ui.frame(), /reference.py/);
  await ui.send('\u001b');
  assert.match(ui.frame(), /可选 · Enter/);
  await ui.send('\r'); await ui.send(' '); await ui.send('\u0013');
  await until(() => ui.frame().includes('确认文件边界') && !ui.frame().includes('正在检查素材'), 'source preview review finishes before confirmation');
  assert.match(ui.frame(), /确认文件边界/u);
  await ui.send('\u0013');
  await until(() => ui.frame().includes('1 个文件') && !ui.frame().includes('添加源码素材'), 'source confirmation returns to the form with one file');
  assert.match(ui.frame(), /1 个文件/);
  config.draft = { ...config.draft, sourceSelections: ['F:/素材/reference.py'], importedFiles: [{ path: 'reference.py', size: 100, digest: 'test-preview' }] };
  for (const side of ['inputs', 'outputs']) {
    await go(`tensorAdd:${side}`); await press('', { return: true });
    assert.match(ui.frame(), /编辑单项/);
    await press('', { rightArrow: true });
    await go(`tensor:${side}:0:shape`); await press('', { leftArrow: true });
    assert.match(ui.frame(), /标量（0 维）/u);
    await press('', { rightArrow: true });
    await go(`tensor:${side}:0:dim:0`);
    if (side === 'inputs') {
      await press('-128');
      assert.match(ui.frame(), /-128/u, 'actual input preserves the minus sign');
      assert.equal(missionFieldStatus(config.draft, `tensor:${side}:0:dim:0`).state, 'error');
      await press('u', { ctrl: true });
    }
    await press('N');
    if (side === 'inputs') {
      await go('tensor:inputs:0:shape'); await press('', { rightArrow: true });
      await go('tensor:inputs:0:dim:0'); await press('u', { ctrl: true }); await press('M');
      await go('tensor:inputs:0:dim:1'); await press('N');
      await go('tensor:inputs:0:dim:0');
      for (const symbol of ['N', 'K', 'C', 'H', 'W', 'D', 'S', '128', '256', '1', 'B']) {
        await press('', { rightArrow: true });
        const selectedLine = ui.frame().split('\n').find((line) => line.includes('第 1 维'));
        assert.match(selectedLine, new RegExp(`第 1 维(?: \\* 必填)?\\s+${symbol}\\s`), 'actual arrow keys escape M/N cycling');
      }
      await go('tensor:inputs:0:shape'); await press('', { rightArrow: true });
      await go('tensor:inputs:0:dim:1'); await press('u', { ctrl: true }); await press('M');
      await go('tensor:inputs:0:dim:2'); await press('N');
      await go('item:done'); await press('', { return: true });
      await go('configurationSemantics'); await press('', { return: true });
      assert.match(ui.frame(), /\[B × M × N\]/u, 'the real overview shows batch-first order');
      await go('tensorItem:inputs:0'); await press('', { return: true });
      await go('tensor:inputs:0:shape'); await press('', { leftArrow: true }); await press('', { leftArrow: true });
      await go('tensor:inputs:0:dim:0'); await press('u', { ctrl: true }); await press('N');
    }
    await go(`tensor:${side}:0:layout`); await press('', { rightArrow: true });
    await go('item:done'); await press('', { return: true });
    await go('configurationSemantics'); await press('', { return: true });
    assert.match(ui.frame(), /float32/u);
    assert.doesNotMatch(ui.frame(), /第 1 维/u, 'overview folds tensor properties');
  }
  await go('tensorItem:inputs:0'); await press('', { return: true });
  await go('item:copy'); await press('', { return: true });
  assert.match(ui.frame(), /x_copy/u);
  await go('item:delete');
  assert.match(ui.frame(), /删除此张量/u);
  assert.match(ui.frame(), /\[Enter\] 删除张量/u);
  await press('', { return: true });
  assert.equal(submissions.length, 0, 'item actions never submit a Mission');
  assert.equal(config.draft.semanticInputs, validForm.semanticInputs);
  assert.doesNotMatch(ui.frame(), /float32\[N\]@contiguous/u);
  await go('baselineMode'); await press('', { rightArrow: true }); // Explicit existing-file route.
  await go('measurementTier');
  while (config.draft.measurementTier !== 'custom') await press('', { rightArrow: true }); // Keep the original explicit four-value editing path.
  for (const field of ['operator', 'goal', 'language', 'target', 'baselineFile', 'semanticMath', 'semanticConstraints', 'semanticBoundaries', 'seed', 'requestedCases', 'requiredCategories', 'atol', 'rtol', 'requiredProfiles', 'primaryProfile', 'warmup', 'repeats', 'settleTolerance', 'maxSettlements']) {
    await go(field);
    if (field === 'baselineFile') await press('', { rightArrow: true });
    else if (field === 'language' || field === 'target') {
      for (let step = 0; config.draft[field] !== validForm[field] && step < 6; step++) await press('', { rightArrow: true });
    }
    else if (field === 'goal') {
      while (config.draft.goalPreset !== 'custom') await press('', { leftArrow: true });
      await press('u', { ctrl: true }); await press(validForm[field]);
    }
    else { await press('u', { ctrl: true }); await press(validForm[field]); }
  }
  await go('execution'); while (config.draft.execution !== 'save') await press('', { leftArrow: true });
  await review();
  assert.equal(submissions.length, 0, 'preview cannot create or start a Mission');
  assert.match(ui.text(), /主场景.*严格.*基线/);
  assert.match(ui.text(), /保护场景/);
  await press('', { return: true });
  await until(() => submissions.length === 1, 'review confirmation saves a Mission');
  assert.equal(submissions[0].execution, 'save');
  assert.equal(submissions[0].repository, '', 'user never manages a Mission directory');
  assert.deepEqual(submissions[0].sourceSelections, ['F:/素材/reference.py']);
  assert.equal(submissions[0].baselineFile, 'reference.py');
  assert.equal(submissions[0].specPath, '');
  for (const field of ['semanticInputs', 'semanticOutputs', 'semanticMath', 'semanticConstraints', 'semanticBoundaries', 'seed', 'atol', 'requiredCategories', 'requiredProfiles', 'warmup', 'repeats', 'settleTolerance', 'maxSettlements']) assert.equal(submissions[0][field], validForm[field], `${field} reaches Production API`);
  assert.equal(doctorCalls, 0);
  await reopen(); await go('execution'); await press('', { rightArrow: true }); await submit();
  await until(() => submissions.length === 2, 'explicit generation is forwarded');
  assert.equal(submissions[1].target, 'ascend-npu');
  assert.equal(submissions[1].language, 'pytorch-python');
  assert.equal(submissions[1].execution, 'generate-only');
  assert.equal(doctorCalls, 0);
  await reopen(); await go('execution'); await press('', { rightArrow: true }); await submit();
  assert.equal(submissions[2].execution, 'start', 'backend authorizes local iteration');
  rejectSubmission = true;
  await reopen(); await submit();
  await until(() => ui.frame().includes('SPEC_TESTS_INVALID'), 'submission failure finishes rendering before checking its error');
  assert.match(ui.frame(), /SPEC_TESTS_INVALID/);
  await press('', { escape: true });
  await go('execution'); await press('', { leftArrow: true }); await press('', { leftArrow: true });
  rejectSubmission = false; releaseSubmission = true;
  await submit(); await ui.send('\r');
  assert.equal(submissions.length, 5, 'double Enter cannot submit twice while pending');
  assert.equal(submissions[4].execution, 'save');
  releaseSubmission(); releaseSubmission = null;
  await delay(80);
  await reopen(); await go('inputMode'); await press('', { rightArrow: true });
  await go('specPath'); await press('F:/任务/existing.json'); await submit();
  assert.equal(submissions[5].inputMode, 'spec-file');
  assert.equal(submissions[5].specPath, 'F:/任务/existing.json');
  assert.equal(submissions[5].semanticInputs, validForm.semanticInputs);
  await ui.send('k');
  await until(() => { const frame = stripVTControlCharacters(ui.writes.at(-1) || ''); return frame.includes('Project Experiences') && frame.includes('Measured tiling'); }, 'experience response renders before checking its contents');
  assert.deepEqual(experienceReads, ['project-ui']);
  assert.match(ui.text(), /Project Experiences/);
  assert.match(ui.text(), /Measured tiling/);
  assert.match(ui.text(), /same-target/);
  await ui.send('\u001b');
  await until(() => ui.frame().includes('[M]'), 'experience panel closes before asking for diagnostics');
  await ui.send('d');
  assert.equal(doctorCalls, 1, 'only explicit D asks for diagnostics');
  await until(() => ui.text().includes('cudaAllocation'), 'diagnostic result renders after its asynchronous state update');
  assert.match(ui.text(), /cudaAllocation/);
  assert.match(ui.text(), /no GPU available/);
  assert.doesNotMatch(ui.text(), /C550 Environment Doctor|mx-smi/);
} finally { await ui.close(); }
check('real Ink keys: no-JSON form, all semantic/test fields, three actions, spec import, error/retry, duplicate suppression, K and D');

const lifecycle = [];
const stdout = new PassThrough();
stdout.on('data', () => {});
await main({ args: [], stdout, services: {
  ensureProductionRuntime: async () => { lifecycle.push('connect'); },
  runDoctor: async () => { throw new Error('must not check hardware on entry'); },
  stopProductionRuntime: async () => { lifecycle.push('release'); },
}, renderApp: (element) => {
  assert.equal(element.type, App);
  lifecycle.push('render');
  return { waitUntilExit: async () => { lifecycle.push('exit'); } };
} });
stdout.destroy();
assert.deepEqual(lifecycle, ['connect', 'render', 'exit', 'release']);
check('real main entry admits a hardware-free client and preserves owned-runtime teardown');
console.log(`[generic-tui-form] ${checks} groups passed (injected API; no backend/hardware acceptance claimed)`);


// Unified knowledge operations use the same K page and injected Production API.
{
  const { knowledgeDetailLines, knowledgeImportPreviewLines, knowledgeProbeLines, editKnowledgeField } = await import('../tools/local-c500-tester/tui-state.mjs');
  const d = 'a'.repeat(64);
  const head = { id: 'knowledge-ui', version: 3, projectId: 'project-ui', kind: 'guidance', source: 'human', title: 'Reviewed method', content: 'One bounded change.',
    author: 'maintainer', status: 'active', visibility: 'project', scope: { operator: 'fixture_op', tags: [], hardware: ['cpu'], dtype: ['float32'], shape: { N: 32 } },
    evidenceRefs: [], verification: { status: 'unverified', evidenceClass: 'human-guidance', publishable: false },
    knowledgeMetadata: { type: 'method', provenance: { sourceType: 'community-code', sources: [{ reference: 'fixture://method', version: 'v1', digest: d }],
      processing: [{ method: 'machine', actor: 'fixture-generator' }, { method: 'human', actor: 'reviewer' }] }, review: { status: 'reviewed', reviewer: 'reviewer' },
      applicability: { hardware: ['cpu'], architectures: [], structures: [], dtypes: ['float32'], layouts: [], shape: [], capabilities: [], software: [] },
      procedure: { action: 'Change one source parameter.', expectedObservation: 'Compare a matched result.', failureCondition: 'Wrong or slower result.', validationMethod: 'Keep all required profiles.' }, relations: [] } };
  const note = { id: 'annotation-ui', version: 1, kind: 'annotation', source: 'human', title: 'Only these conditions', status: 'active',
    content: 'Hypothesis only.', feedback: { type: 'manual', knowledge: [{ id: head.id, version: 3 }], category: 'limitation' }, verification: { evidenceClass: 'human-annotation' } };
  const unrelated = { ...note, id: 'wrong-version-private-marker', feedback: { ...note.feedback, knowledge: [{ id: head.id, version: 2 }] } };
  const details = knowledgeDetailLines(head, [note, unrelated]).join('\n');
  assert.match(details, /machine.*fixture-generator/); assert.match(details, /human.*reviewer/); assert.match(details, /annotation-ui/);
  assert.doesNotMatch(details, /wrong-version-private-marker/); assert.match(details, /不按票数裁决/); assert.match(details, /publishable false/);
  const preview = { materialDigest: d, previewDigest: d, repositoryRevision: 4, actions: [] };
  assert.match(knowledgeImportPreviewLines({ file: { path: 'fixture.json', byteLength: 2, digest: d, value: { sourceKey: 'fixture' } }, preview, stale: true }).join('\n'), /失效.*重新预览/);
  const probeText = knowledgeProbeLines({ context: { items: [] }, selection: { policyVersion: 'fixture', selected: [], excluded: [], gaps: [{ code: 'missing-condition' }], excludedUnauthorized: 2 } }).join('\n');
  assert.match(probeText, /missing-condition/); assert.match(probeText, /权限受限 2/); assert.match(probeText, /不等于.*性能收益/); assert.match(probeText, /不放宽条件/);
  let editor = { kind: 'revise', index: 0, values: { title: 'old', content: 'preserved' } };
  const original = structuredClone(editor); editor = editKnowledgeField(editor, 'u', { ctrl: true }); assert.equal(editor.values.title, ''); assert.deepEqual(original.values, { title: 'old', content: 'preserved' });
  editor = editKnowledgeField(editor, 'x'.repeat(200)); assert.equal(editor.values.title.length, 160); assert.equal(editor.values.content, 'preserved');
  check('knowledge detail preserves machine origin, exact-version annotation and unknown gaps without evidence promotion');

  let live = structuredClone(head), fileDigest = 'first-file', applied = 0, previews = 0;
  const calls = [], snap = structuredClone(snapshot);
  snap.state.projects = [{ id: 'project-ui', updatedAt: 'fixture-project-clock', knowledgeAccess: { allowedProjectIds: [] } }];
  const material = { schemaVersion: 'operator-studio.knowledge-import/v1', sourceKey: 'fixture-package', entries: [] };
  const api = {
    loadTuiState: async () => structuredClone(snap), selectMission: async () => ({ state: snap.state }),
    loadProjectExperiences: async () => ({ repositoryRevision: 4, experiences: [structuredClone(live), structuredClone(note)] }),
    getProjectExperience: async (projectId, id, options) => { calls.push(['get', projectId, id, structuredClone(options)]); return { experience: { ...structuredClone(live), ...(options.version ? { version: options.version } : {}) } }; },
    readKnowledgeMaterialFile: async location => { calls.push(['file', location]); return { path: location, digest: fileDigest, byteLength: 2, value: material }; },
    previewKnowledgeImport: async (projectId, value) => { previews++; calls.push(['preview', projectId, value]); return { ...preview }; },
    applyKnowledgeImport: async (projectId, value, binding) => { applied++; calls.push(['apply', projectId, value, binding]); return { created: 0, updated: 0, unchanged: 1 }; },
    updateProjectExperience: async (projectId, id, patch, options) => { calls.push(['update', projectId, id, structuredClone(patch), structuredClone(options)]); live = { ...live, ...patch, version: live.version + 1 }; return { experience: structuredClone(live) }; },
    probeProjectKnowledge: async (projectId, query) => { calls.push(['probe', projectId, structuredClone(query)]); return { context: { items: [] }, selection: { selected: [], excluded: [], excludedUnauthorized: 0, gaps: [{ code: 'conditions-unknown' }] } }; },
    configureKnowledgeAccess: async (...args) => { calls.push(['access', ...structuredClone(args)]); return {}; },
    annotateKnowledge: async (...args) => { calls.push(['annotation', ...structuredClone(args)]); return {}; },
    runDoctor: async () => { throw new Error('knowledge view must not run Doctor'); },
  };
  const panel = await mount(React.createElement(App, { services: api }), { columns: 100, rows: 22 });
  const frame = () => stripVTControlCharacters([...panel.writes].reverse().find(write => write.includes('Project Experiences')) || '');
  try {
    await until(() => panel.frame().includes('1 个任务'), 'knowledge fixture Mission list loaded');
    await panel.send('1'); await panel.send('\r'); await until(() => panel.frame().includes('[M]'), 'existing Mission opened');
    await panel.send('k'); await until(() => frame().includes('Project Experiences'), 'knowledge list opened');
    await panel.send('i'); await panel.send('F:/fixture-knowledge.json'); await panel.send('\r');
    await until(() => frame().includes('预览待确认'), 'material preview shown before any apply'); assert.equal(applied, 0); assert.equal(previews, 1);
    fileDigest = 'changed-file'; await panel.send('a'); await until(() => frame().includes('失效'), 'file change invalidates preview'); assert.equal(applied, 0);
    await panel.send('a'); assert.equal(applied, 0, 'invalidated preview never applies on another key');
    await panel.send('r'); await until(() => frame().includes('预览待确认'), 'explicit re-preview returns an actionable preview');
    await panel.send('a'); await until(() => frame().includes('本预览已应用'), 'successful application receipt is shown'); assert.equal(applied, 1);
    await panel.send('a'); assert.equal(applied, 1, 'already applied preview cannot duplicate apply');
    await panel.send('\u001b'); await panel.send('\r'); await until(() => frame().includes('knowledge-ui v3'), 'latest detail identity shown');
    await panel.send('['); await until(() => frame().includes('knowledge-ui v2'), 'history loaded by API version');
    const writesBeforeHistory = calls.filter(row => row[0] === 'update').length;
    await panel.send('x'); await panel.send('e'); assert.equal(calls.filter(row => row[0] === 'update').length, writesBeforeHistory, 'history remains read-only');
    await panel.send(']'); await until(() => frame().includes('knowledge-ui v3'), 'head reloaded');
    await panel.send('x'); await until(() => live.version === 4, 'status update finishes');
    const mutation = calls.find(row => row[0] === 'update'); assert.equal(mutation[3].status, 'archived'); assert.deepEqual(mutation[4], { expectedVersion: 3 });
    await panel.send('m'); await until(() => calls.some(row => row[0] === 'probe'), 'existing Mission probe requested');
    const probeCall = calls.find(row => row[0] === 'probe'); assert.deepEqual(probeCall.slice(1), ['project-ui', { missionId: 'mission-ui', roundId: 'knowledge-probe' }]);
    await panel.send('r'); assert.equal(calls.filter(row => row[0] === 'probe').length, 2, 'explicit refresh retains current-Mission source, never prior file');
    assert.equal(calls.some(row => row[0] === 'annotation' || row[0] === 'access'), false);
    assert.equal(JSON.stringify(snap.state.iterationStats), JSON.stringify(snapshot.state.iterationStats));
    assert.ok(frame().trimEnd().split('\n').length <= 20, 'knowledge page fits its terminal');
  } finally { await panel.close(); }
  check('real Ink knowledge preview invalidation, version read-only, expectedVersion maintenance and existing-Mission probe use one API path');
}

{
  const fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const { createHash } = await import('node:crypto');
  const { readKnowledgeMaterialFile } = await import('../tools/local-c500-tester/production-api.mjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'knowledge-file-ui-'));
  try {
    const file = path.join(root, 'material.json'), bytes = Buffer.from('\ufeff{"title":"固定材料"}', 'utf8');
    await fs.writeFile(file, bytes);
    const value = await readKnowledgeMaterialFile(file); assert.deepEqual(value.value, { title: '固定材料' }); assert.equal(value.byteLength, bytes.length);
    assert.equal(value.digest, createHash('sha256').update(bytes).digest('hex'));
    await assert.rejects(readKnowledgeMaterialFile('relative.json'), error => error.code === 'KNOWLEDGE_FILE_INVALID');
    await assert.rejects(readKnowledgeMaterialFile(file, { maximumBytes: 1 }), error => error.code === 'KNOWLEDGE_FILE_INVALID');
    for (const bad of [Buffer.from('[1]'), Buffer.from('null'), Buffer.from('{bad}'), Buffer.from([0xff, 0xfe])]) {
      await fs.writeFile(file, bad); await assert.rejects(readKnowledgeMaterialFile(file), error => error.code === 'KNOWLEDGE_FILE_INVALID');
    }
  } finally { assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('knowledge-file-ui-')); await fs.rm(root, { recursive: true, force: true }); }
  check('knowledge file import validates bounded explicit UTF-8 objects and pins original bytes');
}


// Bound application knowledge feedback is descriptive and cannot cross Mission identity.
{
  const identity = { missionId:'mission-ui',projectId:'project-ui',manifestDigest:'manifest',candidateId:'candidate-2',
    patchDigest:'patch',sourceRunId:'source-run',roundId:'round-1',taskId:'task',testRunId:'test' };
  const sample = structuredClone(snapshot);
  sample.state.iterationStats.pendingFeedback = { ...identity,experienceCollection:{source:'pending-feedback',status:'recorded',binding:identity,
    recorded:1,existing:0,records:[{id:'obs-current',version:1,status:'recorded'}],knowledgeFeedback:{
      audit:{observation:{id:'obs-current',version:1},recalled:[{id:'k-source',version:2}],injected:[{id:'k-source',version:2}],
        planned:[{id:'k-source',version:2}],applied:[],actualUse:'unknown',resultUsable:'unknown',attribution:'inconclusive'},
      records:[{id:'annotation-current',version:1,key:'planned:k-source',status:'recorded'}],gaps:['knowledge-actual-source-adoption-unproven']}}};
  const shown=roundExperienceLines(sample).join('\n');
  assert.match(shown,/原观察 obs-current v1/); assert.match(shown,/计划采用 k-source v2/); assert.match(shown,/源码映射 无/);
  assert.match(shown,/使用状态 unknown.*因果判断 inconclusive/); assert.match(shown,/源码映射不等于有效实验或因果归因/);
  assert.match(shown,/annotation-current v1/); assert.match(shown,/knowledge-actual-source-adoption-unproven/);
  const foreign=structuredClone(sample); foreign.state.iterationStats.pendingFeedback.experienceCollection.binding.candidateId='foreign';
  assert.doesNotMatch(roundExperienceLines(foreign).join('\n'),/annotation-current|k-source|obs-current|因果判断/);
  const missing=structuredClone(sample); missing.state.iterationStats.pendingFeedback.experienceCollection.knowledgeFeedback.audit.observation.id='foreign-observation';
  const unavailable=roundExperienceLines(missing).join('\n'); assert.match(unavailable,/原观察身份未核对/); assert.doesNotMatch(unavailable,/annotation-current|k-source|foreign-observation/);
  const recovering=structuredClone(sample); recovering.state.workflowRecovery={commandRecovery:{status:'blocked',missionId:'mission-ui',failure:{details:{type:'settle-pending-candidate',cause:'EXPERIENCE_STORE_CORRUPT'}}}};
  const blocked=roundExperienceLines(recovering).join('\n'); assert.match(blocked,/反馈写入待核实/); assert.doesNotMatch(blocked,/annotation-current|obs-current|计划采用/);
  check('knowledge feedback view describes exact observed receipt and hides foreign or unrecovered claims');
}
